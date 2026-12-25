import { describe, expect, it } from 'vitest';
import {
  agentCommand,
  COMMAND_CATALOG,
  assertCommandCatalogMatches,
  renderCommandHelp,
  renderSkillCommandIndex,
} from '../../src/commands/catalog.js';

describe('command catalog', () => {
  it('generates help and the skill index from the same complete registry', () => {
    const names = COMMAND_CATALOG.flatMap((entry) => entry.names);
    for (const name of names) {
      expect(renderCommandHelp('zh')).toContain(`\`${name}`);
      expect(renderCommandHelp('en')).toContain(`\`${name}`);
      expect(renderSkillCommandIndex()).toContain(`\`${name}`);
    }
    expect(names).toContain('/secret');
    expect(names).toContain('/language');
  });

  it('rejects handler/help drift in either direction', () => {
    const names = COMMAND_CATALOG.flatMap((entry) => entry.names);
    expect(() => assertCommandCatalogMatches(names)).not.toThrow();
    expect(() => assertCommandCatalogMatches(names.slice(1))).toThrow('command catalog drift');
    expect(() => assertCommandCatalogMatches([...names, '/ghost'])).toThrow('command catalog drift');
  });

  it('decides what the agent may run, and what a person approves first', () => {
    const rule = (line: string) => {
      const command = agentCommand(line);
      return command && [command.needsApproval, command.guarded, command.afterTurn];
    };
    expect(rule('/stop')).toBeUndefined();
    expect(rule('/ask why')).toBeUndefined();
    expect(rule('/nothing')).toBeUndefined();
    expect(rule('model use x')).toBeUndefined();
    expect(rule('/status')).toEqual([false, false, false]);
    expect(rule('/model')).toEqual([false, false, false]);
    expect(rule('/model use x')).toEqual([true, false, false]);
    expect(rule('/permission')).toEqual([false, true, false]);
    expect(rule('/permission bypass global')).toEqual([true, true, false]);
    expect(rule('/invite list')).toEqual([false, true, false]);
    expect(rule('/provider add x')).toEqual([true, true, false]);
    expect(rule('/open shop')).toEqual([false, false, false]);
    expect(rule('/archive list')).toEqual([false, false, false]);
    expect(rule('/archive LIST')).toEqual([true, false, false]);
    expect(rule('/reset')).toEqual([true, false, true]);
    expect(agentCommand('  /mode\n deep ')?.line).toBe('/mode deep');
  });
});
