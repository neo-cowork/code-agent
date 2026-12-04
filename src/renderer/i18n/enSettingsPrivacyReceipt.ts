// ============================================================================
// Settings namespace translations (en/PrivacyReceipt) — outbound secret mask receipt
// (N-PROMPT-SECRET-MASK-FU2; enSettingsWork is at the max-lines cap, so this is a
// standalone module mirroring zhSettingsPrivacyReceipt)
// ============================================================================

export const enSettingsPrivacyReceipt = {
    outboundMaskReceipt: {
      lastRequest: 'Last request: {count} replaced ({breakdown})',
      kindCount: '{kind} {count}',
      kindLabels: {
        BASIC_AUTH: 'Username and password in a link',
        COOKIE: 'Website sign-in data',
        ENV_SECRET: 'Secret in a config file',
        OPENAI_KEY: 'OpenAI key',
        GCP_KEY: 'Google key',
        GENERIC_API_KEY: 'Service key',
        BEARER_TOKEN: 'Sign-in token',
        GITHUB_PAT: 'GitHub access token',
        GITHUB_TOKEN: 'GitHub token',
        SLACK_TOKEN: 'Slack token',
        AWS_ACCESS_KEY: 'AWS access key',
        URL_QUERY_TOKEN: 'Token in a link',
        JWT_TOKEN: 'Sign-in credential',
        PRIVATE_KEY: 'Private key',
        CARD_NUMBER: 'Card number',
        EMAIL: 'Email address',
      },
      otherKind: 'Other sensitive info',
      noneYet: 'No replacements yet',
      expand: 'Show details',
      collapse: 'Hide details',
      noPlaintextHint: 'Details show only the kind and the placeholder the vendor received — never the original value.',
    },
    privacyLabels: {
      transcriptionService: 'Provider: ',
    },
};
