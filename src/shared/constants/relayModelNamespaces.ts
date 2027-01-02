// Shared with host discovery. A latest alias belongs to the namespace before
// the slash, even when its model name contains another vendor's keyword.
export const RELAY_MODEL_NAMESPACES = {
  claude: /^~?anthropic\//,
  openai: /^~?openai\//,
  gemini: /^~google\//,
  deepseek: /^~?deepseek\//,
  moonshot: /^~?(?:moonshotai|moonshot)\//,
  zhipu: /^~?(?:z-ai|zai-org|zhipu)\//,
  grok: /^~?x-?ai\//,
};
