import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: '.',
  outDir: '.output',
  // GUARD(test: extension/test/extension-config.test.ts::writes no preload hints for chunks): Chrome logs one resource mismatch per chunk, which buries real errors
  vite: () => ({ build: { modulePreload: false } }),
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      name: 'SFDT for Salesforce',
      description:
        'Productivity tools for Salesforce admins & developers — Flow, Setup, Object Manager, record pages, SOQL/REST/SOAP & AI.',
      permissions: [
        'storage',
        'clipboardWrite',
        'cookies',
        'contextMenus',
        ...(isFirefox ? [] : ['sidePanel']),
      ],
      ...(isFirefox
        ? {
            sidebar_action: {
              default_panel: 'sidepanel.html',
              default_title: 'SFDT Panel',
              default_icon: {
                16: 'icon/16.png',
                32: 'icon/32.png',
              },
            },
          }
        : {
            side_panel: { default_path: 'sidepanel.html' },
          }),
      // GUARD(test: extension/test/extension-config.test.ts::keeps the sessions of an incognito window apart): an incognito window would share the sessions of the normal profile
      incognito: 'split',
      action: {
        default_title: 'SFDT for Salesforce',
        default_popup: 'popup.html',
      },
      commands: {
        'open-workspace': {
          suggested_key: { default: 'Ctrl+Shift+E', mac: 'Command+Shift+E' },
          description: 'Open the SFDT Workspace tab',
        },
        'open-palette': {
          suggested_key: { default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' },
          description: 'Open the SFDT quick menu',
        },
        'toggle-inspector': {
          description: 'Toggle the SFDT inspector',
        },
      },
      host_permissions: [
        'https://*.salesforce.com/*',
        'https://*.salesforce-setup.com/*',
        'https://*.my.salesforce.com/*',
        'https://*.lightning.force.com/*',
        'https://*.my.salesforce.mil/*',
        'https://*.lightning.force.mil/*',
        'https://*.sfcrmapps.cn/*',
        'https://*.mcas.ms/*',
        // GUARD(test: extension/test/extension-config.test.ts::may call the bridge on this machine): Chrome would block every call to the local bridge
        'http://localhost/*',
        'http://127.0.0.1/*',
      ],
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    };
  },
});
