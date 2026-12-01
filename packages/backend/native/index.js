/** @type {import('.')} */
let binding;
try {
  binding = require('./server-native.node');
} catch (defaultError) {
  try {
    binding =
      process.arch === 'arm64'
        ? require('./server-native.arm64.node')
        : process.arch === 'arm'
          ? require('./server-native.armv7.node')
          : require('./server-native.x64.node');
  } catch (architectureError) {
    throw new AggregateError(
      [defaultError, architectureError],
      `Unable to load AFFiNE server-native for ${process.arch}`
    );
  }
}

module.exports = binding;
