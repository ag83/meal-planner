import { Readability } from '@mozilla/readability'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type ExtractedRecipe, extractRecipe } from '../extract'
import { loadFixture } from './fixtures'

const PAGE_URL = 'https://x.test/recipes/1'

const PAGE_URLS = {
  gastronom: 'https://www.gastronom.ru/recipe/7843/ragu-po-provanski',
  iamcook: 'https://www.iamcook.ru/showrecipe/14971',
  '1001eda': 'https://www.1001eda.com/tushenye-kabachki-s-myasom',
  povarenok: 'https://www.povarenok.ru/recipes/show/91134/',
  russianfood: 'https://www.russianfood.com/recipes/recipe.php?rid=136173'
}

const fromFixture = (name: keyof typeof PAGE_URLS): ExtractedRecipe =>
  extractRecipe(loadFixture(name), PAGE_URLS[name])

const SENTENCE =
  'Нарежьте кабачки кубиками, обжарьте их на сковороде, посолите и тушите до готовности.'

const paragraphs = `<p>${SENTENCE}</p>`.repeat(8)

const html = (body: string, head = ''): string =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`

const fromPage = (body: string, head = ''): ExtractedRecipe =>
  extractRecipe(html(body, head), PAGE_URL)

const ldRecipe = (fields: Record<string, unknown>): string =>
  `<script type="application/ld+json">${JSON.stringify({ '@type': 'Recipe', ...fields })}</script>`

const ogTitle = (title: string): string => `<meta property="og:title" content="${title}">`

const ogImage = (address: string): string => `<meta property="og:image" content="${address}">`

describe('extractRecipe on saved pages', () => {
  it('renders the structured recipe from gastronom as text', () => {
    const result = fromFixture('gastronom')

    expect(result.title).toBe('Рагу по-провански')
    expect(result.imageUrl?.startsWith('https://images.gastronom.ru/')).toBe(true)
    expect(result.ingredients).toHaveLength(14)
    expect(result.steps).toHaveLength(4)
    expect(result.text.startsWith('Ингредиенты\n• Цукини')).toBe(true)
    expect(result.text).toContain('\n\nПриготовление\n1. Подготовьте')
    expect(result.canonicalUrl).toBe(PAGE_URLS.gastronom)
  })

  it('reads the body of iamcook with readability', () => {
    const result = fromFixture('iamcook')

    expect(result.title).toBe('Тушеная говядина с кабачками')
    expect(result.imageUrl).toBe(
      'https://img.iamcook.ru/2018/upl/recipes/zen/u-afccb5101ecc0e9b187e62634fe36de0.jpg'
    )
    expect(result.ingredients).toBeNull()
    expect(result.steps).toBeNull()
    expect(result.canonicalUrl).toBeNull()
    expect(result.text).toContain('кабачк')
    expect(result.text).toContain('Влейте протертые помидоры')
  })

  it('keeps the linked ingredient list of iamcook', () => {
    const { text } = fromFixture('iamcook')

    expect(text).toContain('Говядина - 400 г\nКабачки - 3 шт. (молодых)\nМорковь - 1 шт.')
    expect(text).toContain('Чеснок - 2 зубчика')
  })

  it.each([
    ['the side menu', 'Без муки'],
    ['related recipes', 'Тушеная говядина с овощами'],
    ['the comment form', 'Написать комментарий'],
    ['new recipes in the footer', 'Куриные котлеты в кляре']
  ])('leaves %s of iamcook out of the text', (_block, snippet) => {
    expect(loadFixture('iamcook')).toContain(snippet)
    expect(fromFixture('iamcook').text).not.toContain(snippet)
  })

  it('prefers the full dish image of 1001eda over its thumbnail og:image', () => {
    const result = fromFixture('1001eda')

    expect(result.title).toBe('Тушеные кабачки с мясом')
    expect(result.imageUrl).toBe('https://www.1001eda.com/wp-content/uploads/2021/10/DSCN9252.jpg')
    expect(result.ingredients).toHaveLength(10)
    expect(result.steps).toHaveLength(5)
  })

  it('reads the recipe from povarenok', () => {
    const result = fromFixture('povarenok')

    expect(result.title).toBe('Кабачки с мясом в мультиварке')
    expect(result.ingredients).toHaveLength(12)
    expect(result.text).toContain('• Мясо (свинина) — 500 г')
  })

  it('reads russianfood, which has no structured data', () => {
    const result = fromFixture('russianfood')

    expect(result.title).toBe('Кабачки, запеченные в духовке, с фаршем и рисом')
    expect(result.imageUrl).toBe(
      'https://www.russianfood.com/dycontent/images_upl/146/big_145541.jpg'
    )
    expect(result.ingredients).toBeNull()
    expect(result.steps).toBeNull()
    expect(result.text).toContain('фарш')
    expect(result.text).toContain('Фарш мясной - 100-150 г')
    expect(result.text).toContain('Готовьте с удовольствием!')
  })

  it.each([
    ['related recipes', 'Бараний рог'],
    ['new recipes', 'Раковое масло'],
    ['the login box', 'Кто там'],
    ['the site search sidebar', 'Поиск по сайту'],
    ['the thanks widget', 'Сказать автору'],
    ['the copyright footer', 'Все права на материалы']
  ])('leaves %s of russianfood out of the text', (_block, snippet) => {
    expect(loadFixture('russianfood')).toContain(snippet)
    expect(fromFixture('russianfood').text).not.toContain(snippet)
  })
})

describe('recipe body', () => {
  it('omits an empty ingredients section', () => {
    const result = fromPage(ldRecipe({ recipeInstructions: ['Нарезать.', 'Сварить.'] }))

    expect(result.text).toBe('Приготовление\n1. Нарезать.\n2. Сварить.')
    expect(result.ingredients).toBeNull()
    expect(result.steps).toEqual(['Нарезать.', 'Сварить.'])
  })

  it('omits an empty steps section', () => {
    const result = fromPage(ldRecipe({ recipeIngredient: ['Свёкла', 'Вода'] }))

    expect(result.text).toBe('Ингредиенты\n• Свёкла\n• Вода')
    expect(result.ingredients).toEqual(['Свёкла', 'Вода'])
    expect(result.steps).toBeNull()
  })

  it('takes the body from microdata when JSON-LD has none, keeping its name and image', () => {
    const result = fromPage(`
      ${ldRecipe({ name: 'Борщ', image: '/ld.jpg' })}
      <div itemscope itemtype="https://schema.org/Recipe">
        <h1 itemprop="name">Другое имя</h1>
        <img itemprop="image" src="/micro.jpg">
        <span itemprop="recipeIngredient">Свёкла</span>
      </div>
    `)

    expect(result.title).toBe('Борщ')
    expect(result.imageUrl).toBe('https://x.test/ld.jpg')
    expect(result.ingredients).toEqual(['Свёкла'])
    expect(result.text).toBe('Ингредиенты\n• Свёкла')
  })

  it('fills a name and image missing from JSON-LD from microdata', () => {
    const result = fromPage(`
      ${ldRecipe({})}
      <div itemscope itemtype="https://schema.org/Recipe">
        <h2 itemprop="name">Борщ</h2>
        <img itemprop="image" src="/micro.jpg">
        <span itemprop="recipeIngredient">Свёкла</span>
      </div>
    `)

    expect(result.title).toBe('Борщ')
    expect(result.imageUrl).toBe('https://x.test/micro.jpg')
  })

  it('ignores microdata when JSON-LD has a body', () => {
    const result = fromPage(`
      ${ldRecipe({ recipeIngredient: ['Свёкла'] })}
      <div itemscope itemtype="https://schema.org/Recipe">
        <h2 itemprop="name">Из микроданных</h2>
        <span itemprop="recipeInstructions">Лишнее.</span>
      </div>
      <h1>Заголовок</h1>
    `)

    expect(result.title).toBe('Заголовок')
    expect(result.text).toBe('Ингредиенты\n• Свёкла')
  })

  it('does not split a sentence where the page source wraps', () => {
    const wrapped = SENTENCE.replaceAll(' ', '\n      ')
    const result = fromPage(`<article>${`<p>\n  ${wrapped}\n</p>\n`.repeat(8)}</article>`)

    expect(result.text).toBe(Array(8).fill(SENTENCE).join('\n'))
  })

  it('breaks readability text at <br> and block tags', () => {
    const result = fromPage(`<article>${paragraphs}<p>Подавать<br>горячим.</p></article>`)

    expect(result.text.endsWith(`${SENTENCE}\nПодавать\nгорячим.`)).toBe(true)
  })

  it.each([
    ['nothing at all', ''],
    ['an empty body', html('')],
    ['only a title and scripts', html('<script>var a = 1</script>', '<title>Борщ</title>')],
    ['only blank elements', html('<div> <p>&nbsp;</p> </div>')]
  ])('throws on a page with %s', (_case, page) => {
    expect(() => extractRecipe(page, PAGE_URL)).toThrow('No recipe text found on this page')
  })
})

describe('pages that omit optional tags', () => {
  const body = `<div><p><img src="/dish.jpg"></p>${paragraphs}</div>`
  const head = '<head><title>Борщ</title></head>'
  const article = Array(8).fill(SENTENCE).join('\n')

  const shapes = [
    ['no <body>', `<!doctype html><html>${head}${body}</html>`],
    ['neither <head> nor <body>', `<!doctype html><html><title>Борщ</title>${body}</html>`],
    ['no <html>', `<!doctype html>${head}<body>${body}</body>`],
    ['none of <html>, <head> and <body>', `<!doctype html><title>Борщ</title>${body}`],
    ['nothing around the content', `<title>Борщ</title>${body}`],
    ['an element between </head> and <body>', `<html>${head}<div></div><body>${body}</body>`],
    ['content before its <body>', `<html>${head}${body}<body></body></html>`],
    ['an element before <html>', `<script></script><html>${head}<body>${body}</body></html>`]
  ]

  it.each(shapes)('reads an unstructured page with %s', (_shape, page) => {
    expect(extractRecipe(page, PAGE_URL)).toMatchObject({
      title: 'Борщ',
      text: article,
      imageUrl: 'https://x.test/dish.jpg'
    })
  })

  it.each(shapes)(
    'reads a structured recipe without an image on a page with %s',
    (_shape, page) => {
      const recipe = ldRecipe({ recipeIngredient: ['Свёкла'] })

      expect(extractRecipe(`${page}${recipe}`, PAGE_URL)).toMatchObject({
        text: 'Ингредиенты\n• Свёкла',
        imageUrl: 'https://x.test/dish.jpg'
      })
    }
  )

  it('keeps the order of content found on both sides of <body>', () => {
    const part = (name: string): string => `<div><p>${name}. ${SENTENCE}</p></div>`.repeat(3)
    const page = `<html>${head}${part('Раз')}<body>${part('Два')}</body>${part('Три')}</html>`

    const { text } = extractRecipe(page, PAGE_URL)

    const expected = ['Раз', 'Два', 'Три'].flatMap((name) => Array(3).fill(`${name}. ${SENTENCE}`))
    expect(text).toBe(expected.join('\n'))
  })

  it.each([
    ['<body>', /<\/?body[^>]*>/gi],
    ['<html>, <head> and <body>', /<\/?(html|head|body)(\s[^>]*)?>/gi]
  ])('reads russianfood the same without its %s tags', (_tags, pattern) => {
    const stripped = loadFixture('russianfood').replace(pattern, '')

    expect(stripped).not.toMatch(pattern)
    expect(extractRecipe(stripped, PAGE_URLS.russianfood)).toEqual(fromFixture('russianfood'))
  })
})

describe('a readability failure', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const breakReadability = (): ReturnType<typeof vi.spyOn> => {
    vi.spyOn(Readability.prototype, 'parse').mockImplementation(() => {
      throw new TypeError('broken')
    })
    return vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  }

  it('does not lose a structured recipe that needed it only for an image', () => {
    const warn = breakReadability()

    const result = fromPage(`${ldRecipe({ recipeIngredient: ['Свёкла'] })}${paragraphs}`)

    expect(result).toMatchObject({ text: 'Ингредиенты\n• Свёкла', imageUrl: null })
    expect(warn).toHaveBeenCalledWith('[web] Readability failed:', expect.any(TypeError))
  })

  it('reports an unstructured page as having no recipe text', () => {
    breakReadability()

    expect(() => fromPage(paragraphs)).toThrow('No recipe text found on this page')
  })
})

describe('pages too complex for readability', () => {
  const nested = (depth: number): string =>
    `${'<div>'.repeat(depth)}${paragraphs}${'</div>'.repeat(depth)}`

  const crowded = `${'<span></span>'.repeat(30_000)}${paragraphs}`

  it('reads markup nested far deeper than real pages are', () => {
    expect(fromPage(nested(60)).text).toContain(SENTENCE)
  })

  it.each([
    ['markup nested too deeply', `${'<div>'.repeat(1000)}дно`],
    ['too many elements', crowded],
    ['too many text and comment nodes', `<div>${'a<!---->'.repeat(60_000)}</div>`]
  ])(
    'gives up quickly on %s',
    (_case, body) => {
      const started = performance.now()

      expect(() => fromPage(body)).toThrow('This page is too complex to read')
      // Unguarded, the nested page alone holds Readability for several seconds.
      expect(performance.now() - started).toBeLessThan(5000)
    },
    60_000
  )

  it('checks elements that follow the closing html tag', () => {
    const page = `${html(paragraphs)}${nested(150)}`

    expect(() => extractRecipe(page, PAGE_URL)).toThrow('This page is too complex to read')
  })

  it('still reads the structured recipe of such a page, without a content image', () => {
    const body = `${ldRecipe({ recipeIngredient: ['Свёкла'] })}<img src="/dish.jpg">${crowded}`

    expect(fromPage(body)).toMatchObject({ text: 'Ингредиенты\n• Свёкла', imageUrl: null })
  })
})

describe('title', () => {
  const head = `${ogTitle('Из og')}<title>Из тега</title>`

  it('prefers the structured name', () => {
    const body = `${ldRecipe({ name: 'Из данных' })}<h1>Из заголовка</h1>${paragraphs}`

    expect(fromPage(body, head).title).toBe('Из данных')
  })

  it('then takes og:title', () => {
    expect(fromPage(`<h1>Из заголовка</h1>${paragraphs}`, head).title).toBe('Из og')
  })

  it('then takes the first h1 as one line', () => {
    const body = `<h1>Борщ<br>
      <b>домашний</b></h1><h1>Второй</h1>${paragraphs}`

    expect(fromPage(body, `${ogTitle(' ')}<title>Из тега</title>`).title).toBe('Борщ домашний')
  })

  it.each([
    ['Борщ | Сайт', 'Борщ'],
    ['Борщ — Сайт', 'Борщ'],
    ['Борщ – Сайт', 'Борщ'],
    ['Борщ - Сайт', 'Борщ'],
    ['Борщ - постный | Сайт', 'Борщ - постный'],
    ['Борщ по-домашнему', 'Борщ по-домашнему'],
    ['Борщ&nbsp;|&nbsp;Сайт', 'Борщ'],
    ['\n  Борщ\n  | Сайт\n', 'Борщ']
  ])('strips the site suffix from the <title> "%s"', (title, expected) => {
    expect(fromPage(`<h1> </h1>${paragraphs}`, `<title>${title}</title>`).title).toBe(expected)
  })

  it('decodes an entity escaped twice in og:title', () => {
    expect(fromPage(paragraphs, ogTitle('Борщ &amp;laquo;дача&amp;raquo;')).title).toBe(
      'Борщ «дача»'
    )
  })

  it('is null when the page offers none', () => {
    expect(fromPage(paragraphs).title).toBeNull()
  })
})

describe('image', () => {
  it('resolves a relative og:image against the page address', () => {
    expect(fromPage(paragraphs, ogImage('/img/a.jpg')).imageUrl).toBe('https://x.test/img/a.jpg')
  })

  it('prefers the structured image', () => {
    const body = `${ldRecipe({ image: 'dish.jpg' })}${paragraphs}`

    expect(fromPage(body, ogImage('/og.jpg')).imageUrl).toBe('https://x.test/recipes/dish.jpg')
  })

  it('falls back to the first image of the main content', () => {
    const body = `
      <div class="sidebar"><img src="/banner.jpg"></div>
      <article><p><img src="//cdn.x.test/dish.jpg"></p>${paragraphs}<img src="/step.jpg"></article>
    `

    expect(fromPage(body).imageUrl).toBe('https://cdn.x.test/dish.jpg')
  })

  it('looks in the main content for a structured recipe without an image', () => {
    const body = `
      ${ldRecipe({ recipeIngredient: ['Свёкла'] })}
      <article><p><img src="/dish.jpg"></p>${paragraphs}</article>
    `

    expect(fromPage(body).imageUrl).toBe('https://x.test/dish.jpg')
  })

  it('skips data: and unusable addresses', () => {
    const body = `
      ${ldRecipe({ image: 'DATA:image/gif;base64,R0lGOD' })}
      <article>
        <p><img src="data:image/gif;base64,R0lGOD"><img src="http://[bad"><img src="  ">
        <img src="/dish.jpg"></p>${paragraphs}
      </article>
    `

    expect(fromPage(body, ogImage('')).imageUrl).toBe('https://x.test/dish.jpg')
  })

  it.each(['ftp://x.test/dish.jpg', 'javascript:alert(1)', 'blob:https://x.test/1'])(
    'falls back to og:image when the structured image is %s',
    (image) => {
      const body = `${ldRecipe({ image, recipeIngredient: ['Свёкла'] })}`

      expect(fromPage(body, ogImage('/og.jpg')).imageUrl).toBe('https://x.test/og.jpg')
    }
  )

  it('is null when the page has no usable image', () => {
    expect(fromPage(paragraphs, ogImage('data:image/png;base64,AAAA')).imageUrl).toBeNull()
  })
})

describe('canonicalUrl', () => {
  const canonical = (href: string): string | null =>
    fromPage(paragraphs, `<link rel="canonical" href="${href}">`).canonicalUrl

  it('resolves the canonical link against the page address', () => {
    expect(canonical('/borsch')).toBe('https://x.test/borsch')
  })

  it.each(['', '   ', 'http://[bad'])('ignores the canonical href "%s"', (href) => {
    expect(canonical(href)).toBeNull()
  })
})
