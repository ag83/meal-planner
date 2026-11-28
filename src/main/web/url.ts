const SCHEME = /^[a-z][a-z0-9+.-]*:/i
// "localhost:3000" has the shape of a scheme but is a host with a port.
const HOST_WITH_PORT = /^[^/?#:]+:\d+(?=$|[/?#])/
const TRACKING_PARAM = /^(utm_[^=]*|fbclid|gclid|yclid)(=|$)/i

export const withScheme = (raw: string): string => {
  const trimmed = raw.trim()
  return SCHEME.test(trimmed) && !HOST_WITH_PORT.test(trimmed) ? trimmed : `https://${trimmed}`
}

export const parseHttpUrl = (raw: string): URL => {
  const url = URL.canParse(raw) ? new URL(raw) : null
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new Error('Only http and https links are supported')
  }
  return url
}

export const normalizeUrl = (raw: string): string => {
  const url = parseHttpUrl(withScheme(raw))
  url.hash = ''
  // Edited as a string: URLSearchParams would re-encode the kept params and
  // destroy percent-encoded windows-1251 values.
  url.search = url.search
    .slice(1)
    .split('&')
    .filter((param) => !TRACKING_PARAM.test(param))
    .join('&')
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
}
