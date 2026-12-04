// ============================================================================
// Settings namespace translations (zh/PrivacyReceipt) — 出云密钥掩码替换回执
// （N-PROMPT-SECRET-MASK-FU2；zhSettingsWork 已贴 max-lines 上限，文案独立成档）
// ============================================================================

export const zhSettingsPrivacyReceipt = {
    outboundMaskReceipt: {
      lastRequest: '最近一次请求：替换 {count} 处（{breakdown}）',
      kindCount: '{kind} {count}',
      kindLabels: {
        BASIC_AUTH: '网址里的账号密码',
        COOKIE: '网站登录信息',
        ENV_SECRET: '配置里的密钥',
        OPENAI_KEY: 'OpenAI 密钥',
        GCP_KEY: 'Google 密钥',
        GENERIC_API_KEY: '服务密钥',
        BEARER_TOKEN: '登录令牌',
        GITHUB_PAT: 'GitHub 访问令牌',
        GITHUB_TOKEN: 'GitHub 令牌',
        SLACK_TOKEN: 'Slack 令牌',
        AWS_ACCESS_KEY: 'AWS 访问密钥',
        URL_QUERY_TOKEN: '链接里的令牌',
        JWT_TOKEN: '登录凭证',
        PRIVATE_KEY: '私钥',
        CARD_NUMBER: '银行卡号',
        EMAIL: '邮箱',
      },
      otherKind: '其他敏感信息',
      noneYet: '还没有替换记录',
      expand: '查看明细',
      collapse: '收起明细',
      noPlaintextHint: '明细只显示种类与厂商收到的占位符，不包含原始值。',
    },
    privacyLabels: {
      transcriptionService: '转写服务: ',
    },
};
