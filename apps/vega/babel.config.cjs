module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // `export * as z`, which zod is written with and the preset leaves out.
  plugins: ['@babel/plugin-transform-export-namespace-from'],
};
