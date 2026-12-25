import type { ModelCatalog } from '../../src/config/model-catalog.js';
import type { LarkModelsResult } from '../../src/adapters/dsh/sdk-extension.js';

export const TEXT_ONLY_CATALOG: ModelCatalog = { readsImages: async () => false };

/** What dsh answers when DeepSeek's API has a key. */
export const DEEPSEEK_LISTING: LarkModelsResult = {
  providers: [
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [] },
    { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4-flash' }, { id: 'deepseek-v4-pro' }] },
  ],
  available: [{ id: 'openai', name: 'OpenAI' }],
};
