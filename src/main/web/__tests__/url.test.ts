import { describe, expect, it } from 'vitest'

import { normalizeUrl, withScheme } from '../url'

const REJECTION = 'Only http and https links are supported'

describe('normalizeUrl', () => {
  it('lowercases scheme and host', () => {
    expect(normalizeUrl('HTTPS://WWW.Povarenok.RU/Recipes/Show')).toBe(
      'https://www.povarenok.ru/Recipes/Show'
    )
  })

  it('drops the fragment', () => {
    expect(normalizeUrl('https://example.com/recipe#comments')).toBe('https://example.com/recipe')
  })

  it('drops utm_*, fbclid, gclid, yclid', () => {
    expect(
      normalizeUrl(
        'https://example.com/recipe?utm_source=a&rid=1&utm_medium=b&fbclid=c&gclid=d&yclid=e'
      )
    ).toBe('https://example.com/recipe?rid=1')
    expect(normalizeUrl('https://example.com/recipe?utm_campaign=a')).toBe(
      'https://example.com/recipe'
    )
  })

  it('keeps other query params', () => {
    const url = 'https://www.russianfood.com/recipes/recipe.php?rid=136173'

    expect(normalizeUrl(url)).toBe(url)
  })

  it('leaves the encoding of kept params untouched', () => {
    expect(normalizeUrl('https://example.com/s?q=%EA%E0+%20&utm_source=a')).toBe(
      'https://example.com/s?q=%EA%E0+%20'
    )
  })

  it('drops a trailing slash except at root', () => {
    expect(normalizeUrl('https://www.povarenok.ru/recipes/show/91134/')).toBe(
      'https://www.povarenok.ru/recipes/show/91134'
    )
    expect(normalizeUrl('https://example.com/recipe/?rid=1')).toBe(
      'https://example.com/recipe?rid=1'
    )
    expect(normalizeUrl('https://example.com/')).toBe('https://example.com/')
    expect(normalizeUrl('https://example.com')).toBe('https://example.com/')
  })

  // A quadratic trim takes minutes on this input; the timeout, not a clock reading, catches it.
  it('stays quick on a long run of slashes inside the path', () => {
    const url = `https://example.com/${'/'.repeat(200_000)}a`

    expect(normalizeUrl(url)).toBe(url)
  }, 30_000)

  it('keeps www', () => {
    expect(normalizeUrl('https://www.example.com/a')).toBe('https://www.example.com/a')
  })

  it('trims whitespace', () => {
    expect(normalizeUrl('  \thttps://example.com/a \n')).toBe('https://example.com/a')
  })

  it('adds https to scheme-less input', () => {
    expect(normalizeUrl('www.povarenok.ru/recipes/show/91134/')).toBe(
      'https://www.povarenok.ru/recipes/show/91134'
    )
  })

  it.each(['ftp://example.com/a', 'javascript:alert(1)', 'file:///C:/secret.txt'])(
    'rejects %s',
    (url) => {
      expect(() => normalizeUrl(url)).toThrow(REJECTION)
    }
  )

  it.each(['', '   ', 'https://', 'not a link', 'https://exa mple.com/a'])(
    'rejects unparsable input "%s" as no web address',
    (url) => {
      expect(() => normalizeUrl(url)).toThrow('This is not a valid web address')
    }
  )
})

describe('withScheme', () => {
  it('trims and prepends https to scheme-less input, keeping the trailing slash', () => {
    expect(withScheme('  www.povarenok.ru/recipes/show/91134/  ')).toBe(
      'https://www.povarenok.ru/recipes/show/91134/'
    )
  })

  it('leaves input that already has a scheme as it is', () => {
    expect(withScheme(' http://example.com/a/ ')).toBe('http://example.com/a/')
    expect(withScheme('javascript:alert(1)')).toBe('javascript:alert(1)')
  })

  it('does not mistake a host with a port for a scheme', () => {
    expect(withScheme('localhost:3000/recipe')).toBe('https://localhost:3000/recipe')
    expect(withScheme('example.com:8080')).toBe('https://example.com:8080')
  })
})
