type VoiceResult = { status: 'done' | 'unverified' | 'failed'; taskTitle: string; detail?: string };

export function voiceWorkNotification(locale: 'zh' | 'en', { status, taskTitle, detail }: VoiceResult) {
  const english = locale === 'en';
  const headlines = english ? {
    done: 'Voice task completed',
    unverified: 'Voice task ended · Needs checking',
    failed: 'Voice task failed',
  } : {
    done: '语音任务完成',
    unverified: '语音任务已结束 · 待核验',
    failed: '语音任务失败',
  };
  // The supplied detail is Chinese host copy, even in an English UI.
  const bodies = english ? {
    done: 'This voice task finished after the call ended.',
    unverified: 'This voice task ended after the call but left no output. Please check the result yourself.',
    failed: 'This voice task failed after the call ended. Open the conversation to see why.',
  } : {
    done: '这件语音派出的任务在通话结束后完成了。',
    unverified: '这件语音派出的任务在通话结束后跑完了，但没有留下产物，请你自己确认一下结果。',
    failed: `这件语音派出的任务在通话结束后失败了：${detail?.trim() || '未给出原因'}`,
  };
  return { title: `${headlines[status]} - ${taskTitle}`, body: bodies[status] };
}
