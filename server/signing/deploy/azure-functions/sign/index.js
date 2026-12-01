// Azure Functions: the Clikgate signing route as an HTTP trigger.
// Keys: CLIKGATE_SIGNING_KEY=azure-kv://<vault>.vault.azure.net/keys/<name>/<version> (the function's managed
// identity needs the "Key Vault Crypto User" role on the key), CLIKGATE_SIGNING_REQUEST_KEY as a Key Vault reference
// in the application settings.
const { azureHandler } = require('@clikgate/signing/service');

module.exports = azureHandler();
