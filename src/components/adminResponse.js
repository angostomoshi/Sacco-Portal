export async function readAdminResponse(response) {
  const unavailable = response.status === 404
    ? 'This administration feature is unavailable. Please ask your administrator to check the server update.'
    : 'The server could not load this page. Please try again or contact your administrator.';
  const type = response.headers?.get?.('content-type');
  if (type && !/application\/(?:[\w.-]+\+)?json\b/i.test(type)) {
    throw new Error(unavailable);
  }
  try {
    const result = await response.json();
    if (!result || typeof result !== 'object') throw new Error('Invalid API response');
    return result;
  } catch {
    throw new Error(unavailable);
  }
}
