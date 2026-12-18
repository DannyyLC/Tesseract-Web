import { DEFAULT_CONTENT_BLOCKED_MESSAGE, resolveContentBlockedMessage } from './content-policy';

describe('resolveContentBlockedMessage', () => {
  it('usa el mensaje del workflow', () => {
    expect(
      resolveContentBlockedMessage({ contentPolicy: { blockedMessage: '  No hablo de eso.  ' } }),
    ).toBe('No hablo de eso.');
  });

  it.each([
    null,
    {},
    { contentPolicy: {} },
    { contentPolicy: { blockedMessage: '   ' } },
    {
      contentPolicy: { blockedMessage: 42 },
    },
  ])('sin mensaje válido usa el default (%p)', (config) => {
    expect(resolveContentBlockedMessage(config)).toBe(DEFAULT_CONTENT_BLOCKED_MESSAGE);
  });
});
