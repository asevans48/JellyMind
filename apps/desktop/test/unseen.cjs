/**
 * Runs before the app in a test, and keeps it off the screen of whoever works on this computer: no window, no place in
 * the Dock, no sound, no question from the system. test/app.ts asks for it, and JELLYMIND_TEST_SHOW=1 turns it off.
 * It is no part of the app that people get: only `package.ts --test` puts it inside, and there is no setting for it.
 */
const { registerHooks } = require('node:module');
const electron = require('electron');

const { app, dialog, systemPreferences } = electron;
const mac = process.platform === 'darwin';
const nothing = () => {};

if (process.env.JELLYMIND_TEST_UNSEEN !== '1') {
  // The copy that tests start says of itself that it stays out of the Dock. To be looked at, it is an app like any other.
  if (mac) {
    app.setActivationPolicy('regular');
    void app.whenReady().then(() => app.focus({ steal: true }));
  }
} else {
  // An app that may not come to the front at all, whatever is done to its window.
  if (mac) {
    app.setActivationPolicy('prohibited');
    Object.assign(app, { focus: nothing, show: nothing });
    Object.assign(app.dock, { show: async () => {}, bounce: () => -1 });
    // The tests bring their own microphone, and macOS would ask on the screen.
    systemPreferences.askForMediaAccess = async () => true;
  }
  // The sound goes nowhere, at the same pace. Muting alone keeps the speakers, or somebody's headphones, busy.
  app.commandLine.appendSwitch('disable-audio-output');
  // Otherwise the play key of the keyboard goes to the video of a test.
  const off = app.commandLine.getSwitchValue('disable-features');
  app.commandLine.appendSwitch('disable-features', [...(off ? [off] : []), 'HardwareMediaKeyHandling', 'MediaSessionService'].join(','));
  // Electron shows a fault that nothing caught in a dialog, and waits for somebody to close it.
  dialog.showErrorBox = (title, text) => console.error(`${title}: ${text}`);
  process.on('uncaughtException', (e) => {
    console.error(e);
    app.exit(1);
  });

  const made = new WeakSet();
  app.on('browser-window-created', (_, window) => {
    // After the constructor, which is where this is told.
    setImmediate(() => {
      if (made.has(window)) return;
      console.error('The app opened a window that the test cannot keep off the screen');
      app.exit(1);
    });
  });
  const Unseen = new Proxy(electron.BrowserWindow, {
    construct(Window, [options = {}]) {
      const window = new Window({
        ...options, show: false,
        webPreferences: {
          ...options.webPreferences,
          // The page draws and plays as if it were on the screen.
          backgroundThrottling: false,
          // Full screen is full for the page alone. macOS would show the window for it.
          disableHtmlFullscreenWindowResize: true,
        },
      });
      for (const way of ['show', 'showInactive', 'focus', 'restore', 'maximize', 'moveTop', 'setFullScreen', 'setSimpleFullScreen', 'setKiosk']) window[way] = nothing;
      made.add(window);
      // A way that nobody thought of ends the test, and does not stay on the screen.
      window.on('show', () => {
        console.error('The window of a test was shown');
        app.exit(1);
      });
      return window;
    },
  });
  // Electron lets nobody replace a part of it, so the app is given a module of this kind in its place.
  globalThis.unseenWindow = Unseen;
  const names = Object.keys(electron).filter((name) => name !== 'BrowserWindow');
  const source = `import * as electron from 'electron';
    export const BrowserWindow = globalThis.unseenWindow;
    export const { ${names.join(', ')} } = electron;`;
  registerHooks({
    resolve: (name, context, next) => (name === 'electron' && context.parentURL?.startsWith('file:') ? { url: 'unseen:electron', format: 'module', shortCircuit: true } : next(name, context)),
    load: (url, context, next) => (url === 'unseen:electron' ? { format: 'module', source, shortCircuit: true } : next(url, context)),
  });
}
