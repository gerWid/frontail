'use strict';

const { parseCookie } = require('cookie');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { Server } = require('socket.io');
const fs = require('fs');
const untildify = require('untildify').default;
const pkg = require('./package.json');
const tail = require('./lib/tail');
const connectBuilder = require('./lib/connect_builder');
const program = require('./lib/options_parser');
const serverBuilder = require('./lib/server_builder');
const daemonize = require('./lib/daemonize');
const logDirScanner = require('./lib/log_dir');

/**
 * Parse args
 */
program.parse(process.argv);
const options = program.opts();
if (program.args.length === 0 && !options.logDir) {
  console.error('Arguments needed, use --help');
  process.exit();
}

/**
 * Validate params
 */
const doAuthorization = !!(options.user && options.password);
const doSecure = !!(options.key && options.certificate);
const sessionSecret = crypto.randomBytes(32).toString('hex');
const files = program.args.join(' ') || `${options.logDir}/*`;
const filesNamespace = crypto.createHash('md5').update(files).digest('hex');
const urlPath = options.urlPath.replace(/\/$/, ''); // remove trailing slash

if (options.daemonize) {
  daemonize(__filename, program, {
    doAuthorization,
    doSecure,
  });
} else {
  /**
   * HTTP(s) server setup
   */
  const appBuilder = connectBuilder(urlPath);
  if (doAuthorization) {
    appBuilder.session(sessionSecret);
    appBuilder.authorize(options.user, options.password);
  }
  appBuilder
    .static(path.join(__dirname, 'web', 'assets'))
    .index(
      path.join(__dirname, 'web', 'index.html'),
      files,
      filesNamespace,
      options.theme,
      pkg.version
    );

  const builder = serverBuilder();
  if (doSecure) {
    builder.secure(options.key, options.certificate);
  }
  const server = builder
    .use(appBuilder.build())
    .port(options.port)
    .host(options.host)
    .build();

  /**
   * socket.io setup
   */
  const io = new Server({ path: `${urlPath}/socket.io` });
  io.attach(server);

  if (doAuthorization) {
    io.use((socket, next) => {
      const handshakeData = socket.request;
      if (handshakeData.headers.cookie) {
        const cookies = parseCookie(handshakeData.headers.cookie);
        const sessionIdEncoded = cookies['connect.sid'];
        if (!sessionIdEncoded) {
          return next(new Error('Session cookie not provided'), false);
        }
        const sessionId = cookieParser.signedCookie(
          sessionIdEncoded,
          sessionSecret
        );
        if (sessionId) {
          return next(null);
        }
        return next(new Error('Invalid cookie'), false);
      }

      return next(new Error('No cookie in header'), false);
    });
  }

  /**
   * Setup UI highlights
   */
  let highlightConfig;
  if (options.uiHighlight) {
    let presetPath;

    if (!options.uiHighlightPreset) {
      presetPath = path.join(__dirname, 'preset', 'default.json');
    } else {
      presetPath = path.resolve(untildify(options.uiHighlightPreset));
    }

    if (fs.existsSync(presetPath)) {
      highlightConfig = JSON.parse(fs.readFileSync(presetPath));
    } else {
      throw new Error(`Preset file ${presetPath} doesn't exists`);
    }
  }

  /**
   * Build the list of sources: explicit [file ...] arguments plus, when
   * --log-dir is given, every tailable file discovered in that directory.
   * stdin ('-') is a single source named 'stdin' and ignores --log-dir.
   */
  const isStdin = program.args[0] === '-';
  const logDir = options.logDir
    ? path.resolve(untildify(options.logDir))
    : null;

  let discovered = [];
  let discoverError = null;
  if (logDir && !isStdin) {
    const scan = logDirScanner.discover(logDir);
    discovered = scan.files;
    discoverError = scan.error;
  }

  // union, explicit files first, deduplicated by resolved path
  const seenPaths = new Set();
  const fileSources = [];
  (isStdin ? [] : program.args).concat(discovered).forEach((file) => {
    const key = path.resolve(file);
    if (!seenPaths.has(key)) {
      seenPaths.add(key);
      fileSources.push(file);
    }
  });

  if (!isStdin && fileSources.length === 0) {
    console.error(
      logDir
        ? `[frontail] ERROR: no log files found in ${logDir}` +
            `${discoverError ? ` (${discoverError})` : ''}`
        : 'Arguments needed, use --help'
    );
    process.exit(1);
  }

  const sources = isStdin ? ['stdin'] : fileSources;

  /**
   * Source preselected in the UI: first explicit file, else "messages" in the
   * log dir, else the first file found.
   */
  const defaultSource = isStdin
    ? null
    : logDirScanner.pickDefault(program.args, fileSources);

  // `[frontail]`-prefixed status output, distinguishable from --stdout lines
  const logStartup = (msg) => console.log(`[frontail] ${msg}`);

  /**
   * Tail each file with its own tailer so every emitted line can be tagged
   * with its source. This lets the UI offer a dropdown to switch between logs
   * when more than one file is tailed.
   */
  const filesSocket = io.of(`/${filesNamespace}`);

  const tailers = [];
  const startTailer = (source) => {
    const target = isStdin ? ['-'] : [source];
    const tailer = tail(target, {
      buffer: options.number,
    });
    tailer.on('line', (line) => {
      filesSocket.emit('line', { line, source });
      if (options.stdout) {
        // echo to stdout (e.g. for docker logs); prefix with the source
        // when tailing multiple files
        console.log(sources.length > 1 ? `${source}: ${line}` : line);
      }
    });
    tailers.push({ source, tailer });
  };
  sources.forEach(startTailer);

  /**
   * Log files created in --log-dir after startup are picked up too: the
   * directory is rescanned on every page load and whenever the rescan button
   * next to the dropdown is pressed. New files get their own tailer, and
   * connected browsers receive the updated list for the dropdown.
   */
  let lastScan = 0;
  const rescanLogDir = () => {
    let changed = false;
    if (!logDir || isStdin) {
      return;
    }
    // spam guard — the browser button lets any client trigger a scan
    if (Date.now() - lastScan < 1000) {
      return;
    }
    lastScan = Date.now();
    logDirScanner.discover(logDir).files.forEach((file) => {
      const key = path.resolve(file);
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        sources.push(file);
        startTailer(file);
        logStartup(`new log file detected: ${file}`);
        changed = true;
      }
    });
    if (changed) {
      filesSocket.emit('options:files', sources, defaultSource);
    }
  };

  /**
   * Upper bound for the "lines" dropdown in the UI, per log file.
   */
  const MAX_HISTORY_LINES = 10000;

  /**
   * When connected send starting data
   */
  filesSocket.on('connection', (socket) => {
    socket.emit('options:lines', options.lines);

    // stdin can't be re-read, so the line count is only adjustable for files
    if (!isStdin) {
      socket.emit('options:line-count', options.number, MAX_HISTORY_LINES);
    }

    /**
     * The "lines" dropdown next to the rescan button: re-read the last N
     * lines of the requested files for this browser only. Only files that are
     * actually tailed are accepted, so no other file can be read this way.
     */
    let historyBusy = false;
    socket.on('history', (request) => {
      const count = Number(request && request.lines);
      if (
        isStdin ||
        historyBusy ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > MAX_HISTORY_LINES ||
        !Array.isArray(request.sources)
      ) {
        return;
      }
      const wanted = request.sources.filter(
        (source, i, list) =>
          sources.indexOf(source) !== -1 && list.indexOf(source) === i
      );
      if (wanted.length === 0) {
        return;
      }
      historyBusy = true;
      Promise.all(wanted.map((source) => tail.readLast(source, count))).then(
        (results) => {
          historyBusy = false;
          const lines = [];
          results.forEach((sourceLines, i) => {
            sourceLines.forEach((line) => {
              lines.push({ line, source: wanted[i] });
            });
          });
          socket.emit('history', { sources: wanted, count, lines });
        }
      );
    });

    if (options.uiHideTopbar) {
      socket.emit('options:hide-topbar');
    }

    if (!options.uiIndent) {
      socket.emit('options:no-indent');
    }

    if (options.uiHighlight) {
      socket.emit('options:highlightConfig', highlightConfig);
    }

    rescanLogDir();
    socket.emit('options:files', sources, defaultSource);

    // manual rescan triggered by the button next to the UI dropdown
    socket.on('rescan', rescanLogDir);

    tailers.forEach(({ source, tailer }) => {
      tailer.getBuffer().forEach((line) => {
        socket.emit('line', { line, source });
      });
    });
  });

  /**
   * Startup diagnostics — status, addresses and a health check for every
   * source.
   */
  const formatBytes = (size) => {
    const units = ['B', 'kB', 'MB', 'GB'];
    const i = Math.min(
      units.length - 1,
      Math.floor(Math.log(size) / Math.log(1024))
    );
    return `${(size / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  };

  const scheme = doSecure ? 'https' : 'http';

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      logStartup(
        `ERROR: ${options.host}:${options.port} is already in use — ` +
          'choose another port (-p) or stop the other process'
      );
    } else if (err.code === 'EACCES') {
      logStartup(
        `ERROR: no permission to bind ${options.host}:${options.port} ` +
          '(ports below 1024 need elevated privileges)'
      );
    } else {
      logStartup(`ERROR: server failed to start: ${err.message}`);
    }
    process.exit(1);
  });

  server.on('listening', () => {
    const address = server.address();

    logStartup(`frontail v${pkg.version} started`);
    if (fs.existsSync('/.dockerenv')) {
      logStartup('environment: docker container');
    }
    logStartup(`listening on ${scheme}://${address.address}:${address.port}`);
    if (address.address === '0.0.0.0' || address.address === '::') {
      logStartup(`  local:   ${scheme}://127.0.0.1:${address.port}${urlPath}`);
      Object.entries(os.networkInterfaces()).forEach(([name, addrs]) => {
        (addrs || []).forEach((a) => {
          if (a.family === 'IPv4' && !a.internal) {
            logStartup(
              `  network: ${scheme}://${a.address}:${address.port}${urlPath} (${name})`
            );
          }
        });
      });
    }
    logStartup(
      `config: theme=${options.theme} | auth=${
        doAuthorization ? 'on' : 'off'
      } | https=${doSecure ? 'on' : 'off'} | stdout-echo=${
        options.stdout ? 'on' : 'off'
      } | buffer=${options.number} lines`
    );

    if (logDir) {
      if (discoverError) {
        logStartup(`WARN log dir ${logDir}: ${discoverError}`);
      } else {
        logStartup(
          `log dir: ${logDir} (${discovered.length} file(s) discovered)`
        );
      }
    }

    logStartup(`tailing ${sources.length} source(s):`);
    let warnings = 0;
    sources.forEach((source) => {
      const isDefault = source === defaultSource ? ' [default]' : '';
      if (source === 'stdin') {
        logStartup('  OK   stdin');
        return;
      }
      try {
        fs.accessSync(source, fs.constants.R_OK);
        const { size } = fs.statSync(source);
        logStartup(
          `  OK   ${source} (${
            size === 0 ? 'empty' : formatBytes(size)
          })${isDefault}`
        );
      } catch (e) {
        warnings += 1;
        logStartup(
          `  WARN ${source}: not readable or missing — ` +
            `lines will appear once the file exists${isDefault}`
        );
      }
    });

    if (warnings === 0) {
      logStartup('ready — all sources look good');
    } else {
      logStartup(`ready — with ${warnings} warning(s), see above`);
    }
  });

  /**
   * Handle signals
   */
  const cleanExit = () => {
    process.exit();
  };
  process.on('SIGINT', cleanExit);
  process.on('SIGTERM', cleanExit);
}
