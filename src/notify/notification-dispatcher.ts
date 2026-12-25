import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { lastRemark, projectName, taskReminder, type TaskContext } from '../card/task-context.js';
import { toolVerb } from '../card/tool-text.js';
import type { NotificationEvent, NotificationPreference, NotificationPreferenceStore } from '../bot/notification-preference-store.js';
import type { OutboundSinkRegistry } from './sinks/registry.js';
import { log } from '../core/logger.js';

interface BilingualTitle {
  zh: string;
  en: string;
}

export class NotificationDispatcher {
  private defaultPreference: NotificationPreference | undefined;

  constructor(private readonly deps: {
    preferences: NotificationPreferenceStore;
    defaultPreference?: NotificationPreference;
    scopeDirectory: ScopeDirectory;
    send(chatId: string, markdown: string, options?: SendOptions): Promise<void>;
    /** Optional outbound sink fan-out (issue #113). Absent = legacy behavior. */
    sinks?: OutboundSinkRegistry;
  }) {
    this.defaultPreference = clonePreference(deps.defaultPreference);
  }

  /** Update the profile fallback without interrupting active bridge runs. */
  setDefaultPreference(preference: NotificationPreference | undefined): void {
    this.defaultPreference = clonePreference(preference);
  }

  /**
   * Primary notification path: send to Feishu (default first-class route) and,
   * when the scope preference lists extra channels, fan out to those sinks.
   * Returns `false` when the event is disabled or no Feishu destination exists.
   */
  async notify(scope: string, event: Exclude<NotificationEvent, 'urgent'>, task: TaskContext, waitingFor?: string): Promise<boolean> {
    const preference = this.deps.preferences.resolve(scope, this.defaultPreference);
    if (!preference?.events.includes(event)) return false;
    const destination = preference.target
      ? this.deps.scopeDirectory.resolve(preference.target) ?? this.deps.scopeDirectory.resolveChat(preference.target)
      : this.deps.scopeDirectory.resolve(scope);
    if (!destination) {
      log.warn('notification', 'target-unavailable', { scope, target: preference.target });
      return false;
    }
    const title = titleForEvent(event, task, waitingFor);
    try {
      await this.deps.send(destination.chatId, bilingualMarkdown(title.zh, title.en), {
        ...(destination.threadId ? { threadId: destination.threadId } : {}),
        ...(destination.messageId ? { replyTo: destination.messageId } : {}),
        ...(preference.mentionUserIds.length > 0
          ? { mentions: preference.mentionUserIds.map((userId) => ({ userId })) }
          : {}),
      });
    } catch (error) {
      log.warn('notification', 'send-failed', { scope, event, error });
      return false;
    }
    if (preference.sinks.length > 0) {
      await this.broadcastSinks(preference.sinks, scope, event, title);
    }
    return true;
  }

  /**
   * Safety-net / fault class notification (issue #113): broadcast to every
   * enabled outbound sink regardless of the per-scope opt-in, so a crash /
   * reconnect / heartbeat anomaly is seen even when a scope has not enabled
   * proactive Feishu reminders. When the scope preference explicitly enables
   * the `urgent` event it is also sent to Feishu.
   */
  async notifyUrgent(scope: string, title: BilingualTitle): Promise<void> {
    const channels = this.deps.sinks?.enabledChannels() ?? [];
    if (channels.length > 0) {
      await this.broadcastSinks(
        channels.map((channel) => channel.id),
        scope,
        'urgent',
        title,
      );
    }
    const preference = this.deps.preferences.resolve(scope, this.defaultPreference);
    if (!preference?.events.includes('urgent')) return;
    const destination = preference.target
      ? this.deps.scopeDirectory.resolve(preference.target) ?? this.deps.scopeDirectory.resolveChat(preference.target)
      : this.deps.scopeDirectory.resolve(scope);
    if (!destination) return;
    try {
      await this.deps.send(destination.chatId, bilingualMarkdown(title.zh, title.en), {
        ...(destination.threadId ? { threadId: destination.threadId } : {}),
        ...(destination.messageId ? { replyTo: destination.messageId } : {}),
      });
    } catch (error) {
      log.warn('notification', 'urgent-send-failed', { scope, error });
    }
  }

  scheduleApprovalReminder(scope: string, toolName: string, task: TaskContext): () => void {
    const preference = this.deps.preferences.resolve(scope, this.defaultPreference);
    if (!preference?.events.includes('approval')) return () => undefined;
    const timer = setTimeout(() => { void this.notify(scope, 'approval', task, toolName); }, preference.approvalReminderMs);
    timer.unref?.();
    return () => clearTimeout(timer);
  }

  private async broadcastSinks(
    channelIds: string[],
    scope: string,
    event: NotificationEvent,
    title: BilingualTitle,
  ): Promise<void> {
    if (!this.deps.sinks || channelIds.length === 0) return;
    try {
      const outcome = await this.deps.sinks.broadcast(channelIds, {
        event,
        title,
      });
      if (outcome.failures.length > 0) {
        log.warn('notification', 'sink-failures', { scope, event, failures: outcome.failures });
      }
    } catch (error) {
      // Fan-out must never destabilize the primary Feishu notification path.
      log.warn('notification', 'sink-broadcast-error', { scope, event, error });
    }
  }
}

/** Says which project and task it is about: the reader may have several of them and this may arrive elsewhere. */
function titleForEvent(event: Exclude<NotificationEvent, 'urgent'>, task: TaskContext, toolName?: string): BilingualTitle {
  const project = projectName(task);
  const lines = (headline: string, locale: 'zh_cn' | 'en_us', remark?: string): string =>
    [headline, taskReminder(task, locale), remark].filter(Boolean).join('\n');
  const remark = lastRemark(task);
  switch (event) {
    case 'completed':
      return {
        zh: lines(`✅ **${project}** 做完了`, 'zh_cn', remark && `结果：${remark}`),
        en: lines(`✅ **${project}** is done`, 'en_us', remark && `Result: ${remark}`),
      };
    case 'failed':
      return {
        zh: lines(`⚠️ **${project}** 没做完，出错了`, 'zh_cn', remark && `停在：${remark}`),
        en: lines(`⚠️ **${project}** stopped with an error`, 'en_us', remark && `Got to: ${remark}`),
      };
    case 'approval':
      return {
        zh: lines(`⏳ **${project}** 还在等你允许${toolName ? `：${toolVerb(toolName, 'zh_cn')}` : ''}`, 'zh_cn'),
        en: lines(`⏳ **${project}** is still waiting for your approval${toolName ? `: ${toolVerb(toolName, 'en_us')}` : ''}`, 'en_us'),
      };
  }
}

function clonePreference(preference: NotificationPreference | undefined): NotificationPreference | undefined {
  return preference
    ? { ...preference, events: [...preference.events], mentionUserIds: [...preference.mentionUserIds], sinks: [...preference.sinks] }
    : undefined;
}
