/**
 * Building blocks of every bot card. Most people read these on a phone, often
 * while walking: a card says one thing, and each control has a row of its own.
 * Only this file may build columns or buttons; `mobile-layout.test.ts` checks it.
 */

export interface ButtonOptions {
  type?: 'default' | 'primary' | 'danger' | 'text';
  /** `large` is 48 px on a phone; `medium` is for controls that should stay in the background. */
  size?: 'medium' | 'large';
  confirm?: { title: string; text: string };
  /** Submits the surrounding form. Feishu needs a name that is unique in the card. */
  submitAs?: string;
}

export function md(content: string): object {
  return { tag: 'markdown', content };
}

/** Text that helps only when someone looks for it. */
export function note(content: string): object {
  return { tag: 'markdown', content, text_size: 'notation' };
}

export function text(content: string): object {
  return { tag: 'div', text: { tag: 'plain_text', content } };
}

export function button(content: string, value: object, options: ButtonOptions = {}): object {
  return {
    tag: 'button',
    ...(options.submitAs ? { name: options.submitAs, form_action_type: 'submit' } : {}),
    text: { tag: 'plain_text', content: clip(content, 100) },
    type: options.type ?? 'default',
    size: options.size ?? 'large',
    width: 'fill',
    value,
    ...(options.confirm
      ? {
          confirm: {
            title: { tag: 'plain_text', content: options.confirm.title },
            text: { tag: 'plain_text', content: options.confirm.text },
          },
        }
      : {}),
  };
}

/** A button that opens a page or a chat instead of calling the bot. */
export function link(content: string, url: string, type: ButtonOptions['type'] = 'primary'): object {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: clip(content, 100) },
    type,
    size: 'large',
    width: 'fill',
    behaviors: [{ type: 'open_url', default_url: url }],
  };
}

export interface SelectOptions {
  placeholder: string;
  options: ReadonlyArray<readonly [value: string, text: string]>;
  current?: string;
  /** Callback outside a form; inside a form pass `name` instead. */
  value?: object;
  name?: string;
  multiple?: boolean;
}

/** A dropdown opens as a full-width list on phones, so it replaces rows of buttons. */
export function select(input: SelectOptions): object {
  const { current } = input;
  return {
    tag: input.multiple ? 'multi_select_static' : 'select_static',
    ...(input.name ? { name: input.name } : {}),
    width: 'fill',
    placeholder: { tag: 'plain_text', content: input.placeholder },
    ...(current !== undefined && input.options.some(([value]) => value === current)
      ? { initial_option: current }
      : {}),
    options: input.options.map(([value, content]) => ({
      text: { tag: 'plain_text', content },
      value,
    })),
    ...(input.value ? { behaviors: [{ type: 'callback', value: input.value }] } : {}),
  };
}

/** A name on the left and its one control on the right, aligned across rows. */
export function field(name: string, control: object): object {
  const column = (weight: number, element: object): object => ({
    tag: 'column', width: 'weighted', weight, vertical_align: 'center', elements: [element],
  });
  return {
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: '8px',
    columns: [column(2, md(name)), column(3, control)],
  };
}

export function input(name: string, placeholder: string, extra: Record<string, unknown> = {}): object {
  return {
    tag: 'input',
    name,
    width: 'fill',
    ...extra,
    placeholder: { tag: 'plain_text', content: placeholder },
  };
}

export function form(name: string, ...elements: object[]): object {
  return { tag: 'form', name, vertical_spacing: '8px', elements };
}

/** Details that stay out of the way until someone opens them. */
export function fold(title: string, ...elements: object[]): object {
  return {
    tag: 'collapsible_panel',
    expanded: false,
    header: {
      title: { tag: 'plain_text', content: title },
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined' },
      icon_position: 'right',
      icon_expanded_angle: -180,
    },
    border: { color: 'grey', corner_radius: '6px' },
    elements,
  };
}

export type CardColor = 'blue' | 'orange' | 'grey';

export function header(title: string, template: CardColor, subtitle?: string): Record<string, unknown> {
  return {
    title: { tag: 'plain_text', content: title },
    ...(subtitle ? { subtitle: { tag: 'plain_text', content: subtitle } } : {}),
    template,
  };
}

export function body(...elements: object[]): Record<string, unknown> {
  return { vertical_spacing: '8px', elements };
}

export function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/** Keep arbitrary text inside one inline code span. */
export function inlineCode(value: string): string {
  return `\`${value.replaceAll('`', "'").replaceAll(/\s+/gu, ' ').trim()}\``;
}

/** The last part of a path: enough to recognize a project or file on a phone. */
export function shortPath(path: string, parts = 1): string {
  const segments = path.split(/[\\/]/u).filter(Boolean);
  return segments.slice(-parts).join('/') || path;
}

/** The shortest end of a path, from its last two folders on, that nothing else is called. */
export function distinctPath(path: string, taken: (name: string) => boolean): string {
  const depth = path.split(/[\\/]/u).filter(Boolean).length;
  for (let parts = 2; parts <= depth; parts += 1) {
    const name = shortPath(path, parts);
    if (!taken(name)) return name;
  }
  return path;
}
