export class ProviderUnavailableError extends Error {}

export async function requestModel({provider, key, fetcher = fetch, signal}, body) {
  const endpoints = {
    openai: 'https://api.openai.com/v1/responses',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    parley: 'https://parley.api.mit.edu/v1/chat/completions',
  };
  if (!Object.hasOwn(endpoints, provider)) throw Error('Select a supported API provider.');
  const local = globalThis.__CARD_COMPASS_LOCAL_API__ === true;
  const endpoint = local ? '/api/model/' + provider : endpoints[provider];
  const auth = !local && provider === 'gemini' ? {'x-goog-api-key': key} : {Authorization: 'Bearer ' + key};
  let response;
  try {
    response = await fetcher(endpoint, {
      method: 'POST', headers: {...auth, 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    const message = local
      ? 'The app server stopped responding. Reload the app and try again.'
      : 'The browser could not connect directly to the provider. Start Card Compass with npm start and open http://127.0.0.1:8000 to use its local connection.';
    throw new ProviderUnavailableError(message, {cause: error});
  }
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500) {
      const error = await response.json().catch(() => ({}));
      throw new ProviderUnavailableError(error.error?.message || 'The selected AI provider is temporarily unavailable (HTTP ' + response.status + ').');
    }
    const error = await response.json().catch(() => ({}));
    throw Error('API request failed (' + response.status + '): ' + String(error.error?.message || error.message || 'Check the provider and model settings').slice(0, 300));
  }
  return response.json();
}

export async function testModelConnection(connection) {
  const prompt = 'Reply with OK.';
  const body = connection.provider === 'parley'
    ? {model:connection.model,max_tokens:32,messages:[{role:'user',content:prompt}]}
    : connection.provider === 'gemini'
      ? {contents:[{role:'user',parts:[{text:prompt}]}]}
      : {model:'gpt-4.1-mini',store:false,input:prompt,max_output_tokens:32};
  const data = await requestModel(connection,body);
  const text = connection.provider === 'parley' ? data.choices?.[0]?.message?.content
    : connection.provider === 'gemini' ? data.candidates?.[0]?.content?.parts?.map(p=>p.text || '').join('')
    : data.output?.flatMap(item=>item.content || []).map(item=>item.text || '').join('');
  if (!text?.trim()) throw Error('The provider returned an empty response. Check the selected model.');
}
