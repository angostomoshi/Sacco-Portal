import { readAdminResponse } from './adminResponse';

test('handles an HTML missing-route response without displaying a JSON parser error', async () => {
  const json = jest.fn();
  await expect(readAdminResponse({ status: 404, headers: { get: () => 'text/html' }, json })).rejects.toThrow('check the server update');
  expect(json).not.toHaveBeenCalled();
});

test('handles invalid JSON and preserves normal API messages', async () => {
  await expect(readAdminResponse({ status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } })).rejects.toThrow('Please try again');
  await expect(readAdminResponse({ status: 403, json: async () => ({ message: 'Access restricted' }) })).resolves.toEqual({ message: 'Access restricted' });
});
