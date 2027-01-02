// ExcelJS only calls Parse. The unzipper root entry also loads an S3 reader that requires
// @aws-sdk/client-s3, which is not installed, so every bundle that includes ExcelJS would fail.
exports.Parse = require('unzipper-modern/lib/parse');
