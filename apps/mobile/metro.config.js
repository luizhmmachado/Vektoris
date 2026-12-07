// Metro configuration for the Expo companion app.
//
// This is a pnpm monorepo and the desktop app depends on React 19, so pnpm
// hoists React 19 into the virtual store (`node_modules/.pnpm/node_modules`).
// Metro walks up from packages inside `.pnpm` and would otherwise pick React 19
// for Expo packages while the app itself uses React 18. Two React copies in one
// bundle mean the renderer never installs the dispatcher of the second copy, and
// expo-camera's permission hook crashes on launch with
// "Cannot read property 'useRef' of null".
//
// Pin every `react` import to the app's own copy so the bundle always has a
// single React instance.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const config = getDefaultConfig(projectRoot);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'react' || moduleName.startsWith('react/')) {
    return context.resolveRequest(
      {
        ...context,
        // Resolve from the app root so node_modules lookup finds
        // apps/mobile/node_modules/react instead of the hoisted React 19.
        originModulePath: path.join(projectRoot, 'index.js'),
      },
      moduleName,
      platform,
    );
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
