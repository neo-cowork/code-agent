// ============================================================================
// jevAdvisory 域词条（Jev 注入扫描 advisory 提示行）—— zh/en 同文件相邻维护。
// 决策卡域（decisionCard.ts）归母单冻结，本域独立成文件。
// ============================================================================

export const jevAdvisoryZh = {
  jevAdvisory: {
    remoteContentFlagged: '注意：本轮读到的内容里疑似夹带了想指挥 Neo 的指令，放行前请再核对一遍。',
  },
};

export const jevAdvisoryEn: typeof jevAdvisoryZh = {
  jevAdvisory: {
    remoteContentFlagged: 'Caution: content read this turn may contain instructions trying to steer Neo. Double-check before allowing.',
  },
};
