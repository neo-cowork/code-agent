import type { WebSocket as WsSocket } from 'ws';
import type { VoiceClientCommand, VoiceFocusContext } from '../../../shared/contract/voice';
import { createLogger } from '../infra/logger';
import { rememberCancelledResponse, send } from './voiceInterruptEvaluation';
import { handleNarrationPlaybackStarted } from './voiceNarrationQueue';
import type { ActiveSession } from './voiceSessionTypes';

const logger = createLogger('VoiceSession');

/** 一条 Renderer WS 的事件绑定。重连换 socket 时原样再绑一次。 */
export function bindVoiceClientHandlers(session: ActiveSession, client: WsSocket, hooks: {
  isCurrent: () => boolean;
  onEnd: () => void;
  onDisconnect: () => void;
  applyFocus: (session: ActiveSession, focus: VoiceFocusContext) => void;
}): void {
  const { id, upstream } = session;
  client.on('message', (data: Buffer, isBinary: boolean) => {
    if (!hooks.isCurrent()) return;
    if (isBinary) {
      // direct 形态的媒体面不经 Host（Renderer 直连上游），这里收到二进制帧只能是
      // 客户端接错了传输形态——丢弃比静默 no-op 转发更接近真相。
      if (upstream.kind === 'relay') upstream.sendAudio(data);
      // 声纹环形缓冲（仅内存，≈30s，通话结束即丢）。tracker 为 null 时零开销。
      session.speaker.tracker?.feed(data);
      // 通话录音上行路（N-L7-REC）。开关关时 recorder 为 null，同样零开销。
      session.recorder?.feedUpstream(data);
      // 采集链探针：首帧 + 每 200 帧记一次，带幅值峰值——没有这行，原生采集
      // 静音/断流与「模型不响应」在日志里不可区分（AEC 判因第三例的教训）。
      session.inboundAudioFrames += 1;
      if (session.inboundAudioFrames === 1 && session.inboundAudioWatchdogTimer) {
        clearTimeout(session.inboundAudioWatchdogTimer);
        session.inboundAudioWatchdogTimer = null;
      }
      if (session.inboundAudioFrames === 1 || session.inboundAudioFrames % 200 === 0) {
        let peak = 0;
        for (let i = 0; i + 1 < data.length; i += 2) {
          const v = Math.abs(data.readInt16LE(i));
          if (v > peak) peak = v;
        }
        logger.info('client audio inbound', {
          voiceSessionId: id, frames: session.inboundAudioFrames, bytes: data.length, peak, relay: upstream.kind === 'relay',
        });
      }
      return;
    }
    let command: VoiceClientCommand;
    try {
      command = JSON.parse(data.toString()) as VoiceClientCommand;
    } catch {
      return;
    }
    // 用户显式挂断走真 teardown，不进宽限窗——他不是断线，是不想打了。
    if (command.type === 'end') hooks.onEnd();
    else if (command.type === 'interrupt') {
      const responseId = upstream.interrupt();
      if (responseId) {
        rememberCancelledResponse(session, responseId);
        send(session.clientRef.current, { type: 'response.cancelled', responseId, reason: 'interrupt' });
      }
    }
    else if (command.type === 'interrupt.playback') {
      const candidate = session.interruption.candidates.get(command.candidateId);
      if (candidate) {
        candidate.assistantPlaying = command.playing;
        candidate.playedMs = command.playedMs;
      }
      logger.info('voice interrupt playback observed', {
        voiceSessionId: id,
        candidateId: command.candidateId,
        playing: command.playing,
        playedMs: command.playedMs,
        queuedMs: command.queuedMs,
      });
    }
    else if (command.type === 'narration.playback_started') {
      handleNarrationPlaybackStarted(session, command.narrationId);
    }
    else if (command.type === 'focus') hooks.applyFocus(session, command.context);
    // PTT/点按手动模式：Renderer 松开（或再点按）后提交这一轮。
    // direct 形态的 commit 走它自己的 data channel，不经过 Host——这里没有它的分支是刻意的。
    else if (command.type === 'commit' && upstream.kind === 'relay') upstream.commit();
    // 音频管线诊断（批 X §5）：AEC 走没走原生、为什么降级，落进 host 日志才能事后判因。
    else if (command.type === 'audio_mode') {
      logger.info('client audio mode', { voiceSessionId: id, mode: command.mode, reason: command.reason });
    }
    else if (command.type === 'audio_diagnostic') {
      logger.info('client audio diagnostic', { voiceSessionId: id, code: command.code });
    }
  });

  // 断了先等重连，别急着落摘要卡：网络抖一下不该变成「一通电话结束 + 另一通开始」。
  client.on('close', () => {
    if (hooks.isCurrent() && session.clientRef.current === client) hooks.onDisconnect();
  });
  client.on('error', () => {
    if (hooks.isCurrent() && session.clientRef.current === client) hooks.onDisconnect();
  });
}
