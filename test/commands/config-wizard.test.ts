import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ModelStore } from '../../src/bot/model-store.js';
import { WizardStore } from '../../src/bot/wizard-store.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import { DshProviderManager } from '../../src/config/dsh-config.js';
import type { LarkModelsRequest, LarkModelsResult } from '../../src/adapters/dsh/sdk-extension.js';
import { DEEPSEEK_LISTING, TEXT_ONLY_CATALOG } from '../fixtures/model-catalog.js';
import { wizardContext, type CommandChannel, type CommandContext } from '../../src/commands/index.js';
import {
  beginWizard,
  handleConfigHubAction,
  handleWizardCardAction,
  type ConfigWizardContext,
} from '../../src/commands/config-wizard.js';

interface CardCapture {
  cards: object[];
  markdowns: string[];
  sendCard: CommandChannel['sendCard'];
  sendMarkdown: CommandChannel['sendMarkdown'];
}

function fakeChannel(): CardCapture & CommandChannel {
  const cards: object[] = [];
  const markdowns: string[] = [];
  return {
    cards,
    markdowns,
    sendCard: vi.fn(async (_chatId: string, card: object) => {
      cards.push(card);
    }) as unknown as CommandChannel['sendCard'],
    sendMarkdown: vi.fn(async (_chatId: string, text: string) => {
      markdowns.push(text);
    }),
    createChat: undefined,
  } as unknown as CommandChannel & CardCapture;
}

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

async function withContext(
  run: (ctx: ConfigWizardContext, root: string, channel: CardCapture & CommandChannel) => Promise<void>,
  overrides: { listModels?: (request: LarkModelsRequest) => Promise<LarkModelsResult> } = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lark-wizard-'));
  const channel = fakeChannel();
  const ctx: ConfigWizardContext = {
    scope: 'chat-a',
    chatId: 'chat-a',
    senderId: 'ou_admin',
    channel,
    dshConfig: new DshProviderManager({
      home: root, env: {}, catalog: TEXT_ONLY_CATALOG,
      listModels: overrides.listModels ?? (async () => structuredClone(DEEPSEEK_LISTING)),
    }),
    accessManager: adminAccess(),
    models: new ModelStore(),
    wizards: new WizardStore(),
    defaultModel: 'deepseek-v4-flash',
  };
  try {
    await run(ctx, root, channel);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function lastCard(channel: CardCapture): Record<string, unknown> {
  return channel.cards[channel.cards.length - 1] as Record<string, unknown>;
}

interface CardElement {
  tag?: string;
  elements?: unknown[];
  columns?: unknown[];
  actions?: unknown[];
  value?: Record<string, unknown>;
  behaviors?: Array<{ type?: string; value?: Record<string, unknown> }>;
}

/** Walk the schema-2.0 card tree and collect every button element. */
function collectButtons(elements: unknown[]): Array<{ value?: Record<string, unknown> }> {
  const buttons: Array<{ value?: Record<string, unknown> }> = [];
  for (const element of elements as CardElement[]) {
    if (element?.tag === 'button') {
      const value = element.behaviors?.find((behavior) => behavior.type === 'callback')?.value;
      buttons.push(value === undefined ? {} : { value });
    }
    if (element?.tag === 'column_set' && Array.isArray(element.columns)) {
      for (const column of element.columns as CardElement[]) {
        if (Array.isArray(column?.elements)) buttons.push(...collectButtons(column.elements));
      }
    }
    if (element?.tag === 'form' && Array.isArray(element.elements)) {
      buttons.push(...collectButtons(element.elements));
    }
    if (element?.tag === 'action' && Array.isArray(element.actions)) {
      buttons.push(...(element.actions as Array<{ value?: Record<string, unknown> }>));
    }
  }
  return buttons;
}

function buttonsOf(card: Record<string, unknown>): Array<{ value?: Record<string, unknown> }> {
  return collectButtons((card.body as { elements: unknown[] }).elements);
}

function wizardValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card)[0]?.value ?? {};
}

function choose(card: Record<string, unknown>, index: number): Record<string, unknown> {
  const values = buttonsOf(card)
    .map((button) => button.value)
    .filter((value) => value?.choose !== undefined);
  return values[index] ?? {};
}

function confirmValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card).find((button) => button.value?.confirm !== undefined)?.value ?? {};
}

function cancelValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card).find((button) => button.value?.cancel !== undefined)?.value ?? {};
}

/** Answer a step with one of its options, by button or dropdown. */
function pick(card: Record<string, unknown>, option: string): Record<string, unknown> {
  const button = buttonsOf(card).find(({ value }) => value?.choose === option)?.value;
  return button ?? { ...cancelValue(card), cancel: undefined, select: true, option };
}

const text = (card: unknown) => JSON.stringify(card);

describe('config wizard', () => {
  /** dsh with one gateway behind `https://gw.example`, which takes the key `good`. */
  function gatewayListing(ctx: () => ConfigWizardContext) {
    return async ({ endpoints, probe }: LarkModelsRequest): Promise<LarkModelsResult> => {
      const offered = [{ id: 'one' }, { id: 'two' }];
      const good = Object.values(await ctx().dshConfig.readCredentials()).includes('good');
      if (probe) {
        if (!good) throw new Error('check the API key');
        return { providers: [{ id: '', name: '', models: offered }], available: [] };
      }
      return {
        providers: Object.keys(endpoints).filter((id) => id !== 'deepseek-official').map((id) => ({
          id, name: id, models: good ? offered : [{ id: 'one' }], ...(good ? {} : { error: 'check the API key' }),
        })),
        available: [{ id: 'openai', name: 'OpenAI' }],
      };
    };
  }

  async function withGateway(
    run: (ctx: ConfigWizardContext, channel: CardCapture & CommandChannel, enterKey: (key: string) => Promise<void>) => Promise<void>,
  ): Promise<void> {
    let current: ConfigWizardContext;
    await withContext(async (ctx, _root, channel) => {
      current = ctx;
      let reference = '';
      let settle: (saved: boolean) => void = () => {};
      ctx.requestSecret = vi.fn(async (ref: string) => {
        reference = ref;
        return { saved: new Promise<boolean>((resolve) => { settle = resolve; }) };
      });
      await run(ctx, channel, async (key) => {
        const [messages, cards] = [channel.markdowns.length, channel.cards.length];
        await ctx.dshConfig.setCredential(reference, key);
        settle(true);
        // The result, then the menu or the next question.
        await vi.waitFor(() => {
          expect(channel.markdowns.length).toBeGreaterThan(messages);
          expect(channel.cards.length).toBeGreaterThan(cards);
        });
      });
    }, { listModels: gatewayListing(() => current) });
  }

  it('sets up a provider dsh ships with nothing but its key', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await beginWizard(ctx, 'provider-add');
      expect(text(lastCard(channel))).toContain('OpenAI');
      await handleWizardCardAction(pick(lastCard(channel), 'openai'), undefined, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('OPENAI_API_KEY');
      expect(ctx.wizards.get('chat-a')).toBeUndefined();
      await enterKey('good');
      expect(channel.markdowns.at(-1)).toContain('已添加 openai，共 2 个模型');
      expect(channel.markdowns.at(-1)).toContain('Added openai with 2 model(s)');
      expect(text(lastCard(channel))).toContain('openai/two');
      expect((await ctx.dshConfig.readSettings())['llm-pi-ai']).toEqual({ providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } } });
    });
  });

  it('sets up any other address with the address and its key', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await beginWizard(ctx, 'provider-add');
      await handleWizardCardAction(pick(lastCard(channel), 'other'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'https://gw.example' }, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('GW_EXAMPLE_API_KEY');
      await enterKey('good');
      expect(channel.markdowns.at(-1)).toContain('已添加 gw.example，共 2 个模型');
      expect(text(lastCard(channel))).toContain('gw-example/two');
    });
  });

  it('says why an address did not work, and takes model IDs for one that lists none', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await beginWizard(ctx, 'provider-add');
      await handleWizardCardAction(pick(lastCard(channel), 'other'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'https://gw.example/v1' }, ctx);
      await enterKey('bad');
      expect(channel.markdowns.at(-1)).toContain('没有拉取到模型列表：check the API key');
      expect((await ctx.dshConfig.readSettings())['llm-pi-ai']).toBeUndefined();

      await handleWizardCardAction(pick(lastCard(channel), 'openai-responses'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'one, three' }, ctx);
      expect(channel.markdowns.at(-1)).toContain('已添加 gw.example');
      expect((await ctx.dshConfig.readSettings())['llm-pi-ai']).toEqual({ providers: { 'gw-example': {
        displayName: 'gw.example', api: 'openai-responses', baseURL: 'https://gw.example/v1',
        apiKeyEnv: 'GW_EXAMPLE_API_KEY', models: [{ id: 'one' }, { id: 'three' }],
      } } });
    });
  });

  it('replaces the key of a provider and says at once when the new one is refused', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await ctx.dshConfig.upsertPiAiProvider({
        id: 'mine', apiKeyEnv: 'MY_KEY', api: 'openai-completions', baseURL: 'https://gw.example/v1', models: [{ id: 'one' }],
      });
      await beginWizard(ctx, 'key-set');
      await handleWizardCardAction(pick(lastCard(channel), 'mine'), undefined, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('MY_KEY');
      await enterKey('bad');
      expect(channel.markdowns.at(-1)).toContain('没有拉取到最新模型：check the API key');
      expect(channel.markdowns.join('\n')).not.toContain('bad');
    });
  });

  it('blocks non-admin users from admin flows', async () => {
    await withContext(async (ctx, _root, channel) => {
      const context = { ...ctx, senderId: 'ou_bystander' };
      await beginWizard(context, 'key-set');
      expect(channel.markdowns.join('\n')).toContain('仅管理员可执行');
      expect(context.wizards.get('chat-a')).toBeUndefined();
    });
  });

  it('stays in the topic it was started in', async () => {
    await withContext(async (ctx, _root, channel) => {
      ctx.thread = { threadId: 'omt_1', replyTo: 'om_1' };
      await handleConfigHubAction('refresh', ctx);
      expect(channel.sendCard).toHaveBeenLastCalledWith('chat-a', expect.anything(), { threadId: 'omt_1', replyTo: 'om_1' });
    });
  });

  it('cancel clears the wizard state', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      const card = lastCard(channel);
      await handleWizardCardAction(cancelValue(card), undefined, ctx);
      expect(ctx.wizards.get('chat-a')).toBeUndefined();
      expect(channel.markdowns.join('\n')).toContain('已取消');
    });
  });

  it('turns the tapped card into the next step, and reports a refused answer on it', async () => {
    await withContext(async (ctx, _root, channel) => {
      const updateCard = vi.fn().mockResolvedValue(undefined);
      ctx.channel = { ...ctx.channel, updateCard };
      ctx.cardMessageId = 'hub';
      const shown = () => updateCard.mock.calls.at(-1)![1] as Record<string, unknown>;
      await handleConfigHubAction('manage', ctx, { option: 'provider-add' });
      await handleWizardCardAction(pick(shown(), 'other'), undefined, ctx);
      await handleWizardCardAction(wizardValue(shown()), { answer: 'Not Valid' }, ctx);
      expect(wizardValue(shown()).step).toBe(1);
      expect(JSON.stringify(shown())).toContain('⚠️');
      await handleWizardCardAction(cancelValue(shown()), undefined, ctx);
      expect(JSON.stringify(shown())).toContain('已取消');
      expect(updateCard.mock.calls.every(([id]) => id === 'hub')).toBe(true);
      expect(channel.markdowns).toEqual([]);
      expect(channel.sendCard).not.toHaveBeenCalled();
    });
  });

  it('renders schema-2.0 cards without the deprecated action container', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      const hub = lastCard(channel);
      expect(JSON.stringify(hub)).not.toContain('"tag":"action"');

      await beginWizard(ctx, 'provider-add');
      const options = lastCard(channel);
      expect(JSON.stringify(options)).not.toContain('"tag":"action"');

      await handleWizardCardAction(pick(options, 'other'), undefined, ctx);
      const text = lastCard(channel);
      expect(JSON.stringify(text)).toContain('"tag":"form"');
      expect(JSON.stringify(text)).toContain('"form_action_type":"submit"');
      expect(JSON.stringify(text)).not.toContain('"tag":"action"');
    });
  });

  it('model-find applies the scope override without admin', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(ctx.models.get('chat-a')).toBe('deepseek-official/deepseek-v4-flash');
      expect(channel.markdowns.join('\n')).toContain('已切换到');
    });
  });

  it('keeps the current step when a second tap arrives for the previous one', async () => {
    await withContext(async (ctx, _root, channel) => {
      const updateCard = vi.fn().mockResolvedValue(undefined);
      ctx.channel = { ...ctx.channel, updateCard };
      ctx.cardMessageId = 'hub';
      const shown = () => updateCard.mock.calls.at(-1)![1] as Record<string, unknown>;
      await ctx.dshConfig.setCredential('ONE', '1');
      await ctx.dshConfig.setCredential('TWO', '2');
      await beginWizard(ctx, 'key-remove');
      const first = shown();
      await handleWizardCardAction(choose(first, 0), undefined, ctx);
      const confirmation = shown();
      await handleWizardCardAction(choose(first, 1), undefined, ctx);
      expect(shown()).not.toBe(confirmation);
      expect(confirmValue(shown())).toMatchObject({ step: 1, confirm: true });
      expect(JSON.stringify(shown())).toContain('`ONE`');
      expect(ctx.wizards.get('chat-a')).toBeDefined();
      expect(channel.markdowns).toEqual([]);
    });
  });

  it('sends the result as a message when the tapped card cannot be updated', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      const card = lastCard(channel);
      ctx.channel = { ...ctx.channel, updateCard: vi.fn().mockRejectedValue(new Error('recalled')) };
      ctx.cardMessageId = 'hub';
      await handleWizardCardAction(choose(card, 0), undefined, ctx);
      expect(channel.markdowns.join('\n')).toContain('已切换到');
    });
  });

  it('model-default also persists the profile preference for new sessions', async () => {
    await withContext(async (ctx, _root, channel) => {
      const preferenceSaved: string[] = [];
      ctx = wizardContext({
        ...ctx,
        wizardStore: ctx.wizards,
        setDefaultModelPreference: async (model: string) => { preferenceSaved.push(model); },
      } as unknown as CommandContext);
      await beginWizard(ctx, 'model-default');
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(preferenceSaved).toEqual(['deepseek-official/deepseek-v4-flash']);
      expect(channel.markdowns.join('\n')).toContain('默认模型已设为');
    });
  });

  it('hub refresh renders direct model choices, marks the current model, and offers reset', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      const card = lastCard(channel);
      const content = JSON.stringify(card);
      expect(content).toContain('provider-add');
      expect(content).toContain('key-set');
      expect(content).toContain('initial_option":"deepseek-official/deepseek-v4-flash"');
      expect(content).toContain('model-use-direct');
      expect(content).toContain('model-reset');
    });
  });

  it('warns only when the model in use cannot be used', async () => {
    let models: Array<{ id: string }> = [];
    await withContext(async (ctx, _root, channel) => {
      const shown = async () => {
        await ctx.dshConfig.listProviders({ refresh: true });
        await handleConfigHubAction('refresh', ctx);
        return text(lastCard(channel));
      };
      await ctx.dshConfig.upsertDeepseekProvider({ apiKeyEnv: 'KEY' });
      expect(await shown()).toContain('当前模型用不了');
      ctx.models.set(ctx.scope, 'deepseek-account/deepseek-flash');
      expect(await shown()).not.toContain('⚠️');
      models = [{ id: 'deepseek-v4-flash' }];
      ctx.models.clear(ctx.scope);
      expect(await shown()).not.toContain('⚠️');
    }, { listModels: async () => ({
      providers: [{ id: 'deepseek-account', name: 'a', models: [{ id: 'deepseek-flash' }] }, { id: 'deepseek-official', name: 'b', models }],
      available: [],
    }) });
  });

  it('stays within what Feishu accepts for a gateway with hundreds of models, all of which can be found', async () => {
    const models = Array.from({ length: 400 }, (_, index) => ({ id: `some-vendor/a-rather-long-model-name-${String(index)}` }));
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      expect(text(lastCard(channel)).length).toBeLessThan(28_000);
      expect(text(lastCard(channel))).toContain('查找模型（共 400 个）');
      await handleConfigHubAction('model-find', ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'nothing-like-it' }, ctx);
      expect(text(lastCard(channel))).toContain('没有匹配的模型');
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME' }, ctx);
      expect(text(lastCard(channel)).length).toBeLessThan(28_000);
      await handleConfigHubAction('model-find', ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME-399' }, ctx);
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(ctx.models.get(ctx.scope)).toBe('openrouter/some-vendor/a-rather-long-model-name-399');
    }, { listModels: async () => ({ providers: [{ id: 'openrouter', name: 'OpenRouter', models }], available: [] }) });
  });

  it('applies and resets a model directly from the hub card', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction(
        'model-use-direct',
        ctx,
        { option: 'deepseek-official/deepseek-v4-pro' },
      );
      expect(ctx.models.get('chat-a')).toBe('deepseek-official/deepseek-v4-pro');
      expect(channel.markdowns.join('\n')).toContain('下一条消息生效');

      await handleConfigHubAction('model-reset', ctx);
      expect(ctx.models.get('chat-a')).toBeUndefined();
      expect(channel.markdowns.join('\n')).toContain('已恢复默认模型');
    });
  });

  it('uses the effective role/default precedence when marking and resetting models', async () => {
    await withContext(async (ctx, _root, channel) => {
      ctx.resolveDefaultModel = async () => 'deepseek-v4-pro';
      await handleConfigHubAction('refresh', ctx);
      expect(JSON.stringify(lastCard(channel))).toContain('initial_option":"deepseek-official/deepseek-v4-pro"');

      ctx.models.set(ctx.scope, 'deepseek-official/deepseek-v4-flash');
      await handleConfigHubAction('model-reset', ctx);
      expect(channel.markdowns.join('\n')).toContain('`deepseek-v4-pro`');
    });
  });

  it('tells apart models of the same name and keeps the provider of the default', async () => {
    await withContext(async (ctx, _root, channel) => {
      await ctx.dshConfig.setDefaultModel('gateway-b/shared');
      ctx.resolveDefaultModel = async () => 'gateway-b/shared';
      await handleConfigHubAction('refresh', ctx);
      const card = text(lastCard(channel));
      expect(card).toContain('shared · gateway-a');
      expect(card).toContain('shared · gateway-b · 默认');
      expect(card).toContain('"initial_option":"gateway-b/shared"');
      expect(card).toContain('model-reset');
    }, { listModels: async () => ({
      providers: ['gateway-a', 'gateway-b'].map((id) => ({ id, name: id, models: [{ id: 'shared' }] })), available: [],
    }) });
  });

  it('keeps the deepseek official base URL root (no /v1 normalization) on update', async () => {
    await withContext(async (ctx, root, channel) => {
      await ctx.dshConfig.upsertDeepseekProvider({ baseURL: 'https://api.deepseek.com' });
      await beginWizard(ctx, 'provider-update');

      // Select deepseek-official, then the base-url field.
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(wizardValue(lastCard(channel)).step).toBe(1);
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(wizardValue(lastCard(channel)).step).toBe(2);

      await handleWizardCardAction(
        wizardValue(lastCard(channel)),
        { answer: 'https://api.deepseek.com' },
        ctx,
      );
      await handleWizardCardAction(confirmValue(lastCard(channel)), undefined, ctx);

      const settings = await ctx.dshConfig.readSettings();
      expect(
        (settings['llm-deepseek'] as Record<string, unknown>)['baseURL'],
      ).toBe('https://api.deepseek.com');
      void root;
    });
  });

  it('falls back to markdown when the hub card send fails', async () => {
    await withContext(async (ctx, _root, channel) => {
      channel.sendCard = vi.fn(async () => {
        throw new Error('card api unavailable');
      }) as unknown as CommandChannel['sendCard'];
      await handleConfigHubAction('refresh', ctx);
      expect(channel.markdowns.join('\n')).toContain('Provider / 模型 / 凭据管理');
      expect(channel.markdowns.join('\n')).toContain('deepseek-official');
    });
  });
});
