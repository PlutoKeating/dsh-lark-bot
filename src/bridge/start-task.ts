import type { LarkChannel } from '@larksuite/channel';
import type { IsolationStore } from '../bot/isolation-store.js';
import type { JobLedger } from '../bot/job-ledger.js';
import type { PermissionControl } from '../bot/permission-control.js';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import type { Project } from '../workspace/store.js';
import { log } from '../core/logger.js';
import { oneLine } from '../card/task-context.js';
import { durableMessageFor, type QueuedMessage } from './channel.js';
import { isolatedScope } from './scope-isolation.js';
import type { ScopeDirectory } from './scope-directory.js';

export interface NewTask {
  title: string;
  /** Everything the agent there needs to know: it sees nothing of this conversation. */
  request: string;
  /** Who asked for it. */
  person: string;
  /** The conversation that starts it. */
  from: string;
}

export interface TaskStarterDeps {
  channel: Pick<LarkChannel, 'send' | 'recallMessage' | 'rawClient'>;
  isolation: Pick<IsolationStore, 'get'>;
  scopeDirectory: Pick<ScopeDirectory, 'register'>;
  permissions: Pick<PermissionControl, 'get' | 'set'>;
  jobs: Pick<JobLedger, 'enqueue'>;
  push: (scope: string, message: QueuedMessage) => void;
}

const FREEDOM: readonly PermissionPolicy[] = ['deny', 'ask', 'allow', 'bypass'];

function stricter(a: PermissionPolicy, b: PermissionPolicy): PermissionPolicy {
  return FREEDOM.indexOf(a) < FREEDOM.indexOf(b) ? a : b;
}

/** Begin a task in a new thread of a project group, as if the person had written it there. */
export async function startTask(deps: TaskStarterDeps, project: Project, task: NewTask): Promise<void> {
  const { chatId } = project;
  const mode = deps.isolation.get(chatId);
  const scopeOf = (threadId: string): string =>
    isolatedScope({ chatId, chatMode: 'group', threadId, senderId: task.person }, mode);
  const own = deps.permissions.get(task.from);
  // Whoever is in the group can go on in the new thread. Rights given to another chat stay there.
  const policy = task.from.split(':', 1)[0] === chatId ? own : stricter(own, deps.permissions.get(chatId));
  // A group that shares one session keeps its own policy, which must not grant more than this one.
  if (mode !== 'topic' && stricter(deps.permissions.get(scopeOf('')), own) !== deps.permissions.get(scopeOf(''))) {
    throw new Error('that group runs with looser permissions than this conversation, so the user has to ask for it there');
  }
  const sent: string[] = [];
  try {
    const root = await deps.channel.send(chatId, { markdown: `🧵 **${oneLine(task.title)}**` });
    sent.push(root.messageId);
    const { data } = await deps.channel.rawClient.im.v1.message.reply({
      path: { message_id: root.messageId },
      data: {
        msg_type: 'text',
        // Naming the person makes Feishu tell them about later messages in the thread.
        content: JSON.stringify({ text: `<at user_id="${task.person}"></at> ${task.request.replaceAll('<', '＜')}` }),
        reply_in_thread: true,
      },
    });
    const messageId = data?.message_id;
    const threadId = data?.thread_id;
    if (!messageId || !threadId) throw new Error('Feishu did not open a thread');
    sent.push(messageId);
    const scope = scopeOf(threadId);
    if (mode === 'topic' && deps.permissions.get(scope) !== policy) await deps.permissions.set(scope, policy);
    deps.scopeDirectory.register(scope, chatId, threadId, 'group', messageId);
    const message: QueuedMessage = {
      messageId, chatId, threadId, chatType: 'group', chatMode: 'group', senderId: task.person, senderType: 'user',
      content: task.request, rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: true,
      createTime: Date.now(), workspaceCwd: project.cwd, handedOver: true,
    };
    await deps.jobs.enqueue(durableMessageFor(message, scope));
    deps.push(scope, message);
  } catch (error) {
    // Nobody works on it, so the group must not look as if somebody did.
    for (const messageId of sent.reverse()) {
      await deps.channel.recallMessage(messageId).catch((failure: unknown) => log.warn('start-task', 'recall-failed', { error: failure }));
    }
    throw error;
  }
}
