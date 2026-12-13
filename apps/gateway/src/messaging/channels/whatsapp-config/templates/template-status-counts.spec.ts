import { templateStatusGroup } from '@tesseract/types';
import { countTemplateStatuses } from './template-status-counts';

describe('templateStatusGroup', () => {
  it.each([
    ['APPROVED', 'approved'],
    ['PENDING', 'pending'],
    ['IN_APPEAL', 'pending'],
    ['REJECTED', 'rejected'],
    ['PAUSED', 'paused'],
    ['DISABLED', 'paused'],
    [null, 'unknown'],
    ['ALGO_NUEVO', 'unknown'],
  ])('%s → %s', (status, group) => {
    expect(templateStatusGroup(status)).toBe(group);
  });
});

describe('countTemplateStatuses', () => {
  it('suma por número; un número sin plantillas sale en ceros', () => {
    const counts = countTemplateStatuses(
      ['a', 'b'],
      [
        { whatsAppConfigId: 'a', status: 'APPROVED', _count: { _all: 3 } },
        { whatsAppConfigId: 'a', status: 'PENDING', _count: { _all: 1 } },
        { whatsAppConfigId: 'a', status: 'IN_APPEAL', _count: { _all: 1 } },
        { whatsAppConfigId: 'otro', status: 'REJECTED', _count: { _all: 9 } },
      ],
    );
    expect(counts.get('a')).toEqual({ approved: 3, pending: 2, rejected: 0, paused: 0, unknown: 0 });
    expect(counts.get('b')).toEqual({ approved: 0, pending: 0, rejected: 0, paused: 0, unknown: 0 });
    expect(counts.has('otro')).toBe(false);
  });
});
