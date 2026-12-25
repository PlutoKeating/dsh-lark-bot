import type { LarkChannel } from '@larksuite/channel';
import type { IsolationStore } from '../bot/isolation-store.js';
import type { JobLedger } from '../bot/job-ledger.js';
import type { PermissionControl } from '../bot/permission-control.js';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import type { Project } from '../workspace/store.js';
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
  /** What the conversation that starts it may do without asking. */
  policy: PermissionPolicy;
}

export interface TaskStarterDeps {
  channel: Pick<LarkChannel, 'send' | 'rawClient'>;
  isolation: Pick<IsolationStore, 'get'>;
  scopeDirectory: Pick<ScopeDirectory, 'register'>;
  permissions: Pick<PermissionControl, 'get' | 'set'>;
  jobs: Pick<JobLedger, 'enqueue'>;
  push: (scope: string, message: QueuedMessage) => void;
}

const FREEDOM: readonly PermissionPolicy[] = ['deny', 'ask', 'allow', 'bypass'];

/** Begin a task in a new thread of a project group, as if the person had written it there. */
export async function startTask(deps: TaskStarterDeps, project: Project, task: NewTask): Promise<void> {
  const { chatId } = project;
  const mode = deps.isolation.get(chatId);
  const scopeOf = (threadId: string): string =>
    isolatedScope({ chatId, chatMode: 'group', threadId, senderId: task.person }, mode);
  // A group that shares one session keeps its own policy, which must not grant more than this one.
  if (mode !== 'topic' && FREEDOM.indexOf(deps.permissions.get(scopeOf(''))) > FREEDOM.indexOf(task.policy)) {
    throw new Error('that group runs with looser permissions than this conversation, so the user has to ask for it there');
  }
  const root = await deps.channel.send(chatId, { markdown: `🧵 **${oneLine(task.title)}**` });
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
  const scope = scopeOf(threadId);
  if (mode === 'topic' && deps.permissions.get(scope) !== task.policy) await deps.permissions.set(scope, task.policy);
  deps.scopeDirectory.register(scope, chatId, threadId, 'group', messageId);
  const message: QueuedMessage = {
    messageId, chatId, threadId, chatType: 'group', chatMode: 'group', senderId: task.person, senderType: 'user',
    content: task.request, rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: true,
    createTime: Date.now(), workspaceCwd: project.cwd,
  };
  await deps.jobs.enqueue(durableMessageFor(message, scope));
  deps.push(scope, message);
}
