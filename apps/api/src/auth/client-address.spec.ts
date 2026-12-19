import { normalizeClientAddress } from './client-address.js';

describe('normalizeClientAddress', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::ffff:cb00:7107', '203.0.113.7'],
    ['::1', '0:0:0:0::/64'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2::9', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['fe80::1%en0', 'fe80:0:0:0::/64'],
    [undefined, 'unknown'],
    ['', 'unknown'],
    ['not an address', 'unknown'],
    ['1:2:3:4:5:6:7:8:9', 'unknown'],
  ])('maps %j to %j', (input, expected) => {
    expect(normalizeClientAddress(input)).toBe(expected);
  });

  it('puts every address of one /64 in the same bucket and others apart', () => {
    expect(normalizeClientAddress('2001:db8:aa:bb::1')).toBe(normalizeClientAddress('2001:db8:aa:bb:dead:beef:0:2'));
    expect(normalizeClientAddress('2001:db8:aa:bb::1')).not.toBe(normalizeClientAddress('2001:db8:aa:bc::1'));
  });
});
