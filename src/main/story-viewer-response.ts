// The Stories viewer's response bounds (MSGR-23.13-DESKTOP), split out of security.ts unchanged for the size gate;
// dispatchCapability() in security.ts still applies them to every stories.* viewer answer.
const storyRef = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
export const integerBetween = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
export function storyViewerResponse(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1) return false;
  if (channel === 'stories.open') return integerBetween(value.count, 0, 500) && integerBetween(value.index, 0, Math.max(0, Number(value.count) - 1));
  if (channel === 'stories.chat') return value.ref === '' || storyRef(value.ref);
  if (channel === 'stories.story') {
    const text = value.kind === 'text';
    const video = value.kind === 'video';
    return (text || video || value.kind === 'photo') && integerBetween(value.count, 1, 500)
      && (value.viewed as string).length === value.count && !/[^01]/.test(value.viewed as string)
      && (value.name as string).length <= 4096 && /^\d+ (min|h) ago$/.test(value.age as string)
      && (value.text as string).length <= 1_048_576 && (value.caption as string).length <= 1_048_576
      && (value.reveal === true || (!text && value.caption === '' && value.hasLink === false))
      && (text ? ['display', 'body', 'mono'].includes(value.font as string) && /^#[0-9A-F]{6}$/.test(value.background as string)
        : value.text === '' && value.font === '' && value.background === '')
      && integerBetween(value.duration, 0, video ? 86_400_000 : 0);
  }
  if (channel !== 'stories.media') return true;
  if (value.state === 'held-frame') {
    return value.rgba === '' && value.width === 0 && value.height === 0
      && integerBetween(value.duration, 1, 86_400_000)
      && integerBetween(value.position, 0, Number(value.duration));
  }
  if (value.state !== 'photo' && value.state !== 'video') {
    return ['transport', 'decrypt', 'decode', 'protected', 'busy', 'paused'].includes(value.state as string)
      && value.rgba === '' && value.width === 0 && value.height === 0 && value.duration === 0 && value.position === 0;
  }
  const video = value.state === 'video', edge = video ? 700 : 1600;
  if (!integerBetween(value.width, 1, edge) || !integerBetween(value.height, 1, edge)
    || !integerBetween(value.duration, video ? 1 : 0, video ? 86_400_000 : 0)
    || !integerBetween(value.position, 0, Number(value.duration))) return false;
  const bytes = Number(value.width) * Number(value.height) * 4, rgba = value.rgba as string;
  const padding = (3 - bytes % 3) % 3;
  return rgba.length === Math.ceil(bytes / 3) * 4
    && !/[^A-Za-z0-9+/]/.test(rgba.slice(0, rgba.length - padding)) && rgba.endsWith('='.repeat(padding));
}
