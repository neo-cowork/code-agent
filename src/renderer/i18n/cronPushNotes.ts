export const cronPushNotesZh = {
  pushNoteTitle: '结果推送',
  pushNotePushed: '结果已推送',
  pushNoteDuplicate: '内容与上次相同，未重复推送',
  pushNoteUnchanged: '内容和上次推送的一样（只是说法不同），没有重复推送',
  pushNoteEmptyBody: '没有可推送的正文，未推送',
  pushNoteEmptyResult: '这次运行没有产出结果，未推送',
  pushNoteObserveMode: '观察模式：已拦下，未推送',
  pushNoteQuietWatchRound: '没有新内容，未推送',
  pushNoteNotifyQuietRound: '未达到通知条件，未推送',
} as const;

export const cronPushNotesEn = {
  pushNoteTitle: 'Result push',
  pushNotePushed: 'Result pushed',
  pushNoteDuplicate: 'Content identical to the last push; not pushed again',
  pushNoteUnchanged: 'Same content as the last push (only worded differently); not pushed again',
  pushNoteEmptyBody: 'Nothing to push in the body; not pushed',
  pushNoteEmptyResult: 'This run produced no result; not pushed',
  pushNoteObserveMode: 'Observe mode: intercepted, not pushed',
  pushNoteQuietWatchRound: 'Nothing new this round; not pushed',
  pushNoteNotifyQuietRound: 'Notify condition not met; not pushed',
} as const;
