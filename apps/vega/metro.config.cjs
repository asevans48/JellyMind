const { readdirSync, realpathSync } = require('node:fs');
const { join, sep } = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/** The shared packages are read where they are, with what the repository installed for them. */
const root = realpathSync(join(__dirname, '../..'));
const packages = join(root, 'packages');

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [packages, join(root, 'node_modules/.pnpm')],
  resolver: {
    extraNodeModules: Object.fromEntries(readdirSync(packages).map((name) => [`@jellymind/${name}`, join(packages, name)])),
    // Only for what Babel adds to the shared packages. Their own dependencies are found beside them first.
    nodeModulesPaths: [join(__dirname, 'node_modules')],
    resolveRequest: (context, name, platform) => {
      // Vega ends the app when it is asked for NativeModules, which this package wants only for the addresses of blobs.
      if (name === 'react-native' && context.originModulePath.includes(`${sep}react-native-url-polyfill${sep}`)) {
        return { type: 'sourceFile', filePath: join(__dirname, 'src/no-native-modules.ts') };
      }
      // The build does this by itself only while there is no function here: on Vega, React Native is Amazon's.
      const amazons = platform === 'kepler' && /^react-native(?=\/|$)/.test(name);
      return context.resolveRequest(context, amazons ? name.replace('react-native', '@amazon-devices/react-native-kepler') : name, platform);
    },
  },
});
