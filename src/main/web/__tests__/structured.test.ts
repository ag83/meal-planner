import { describe, expect, it } from 'vitest'

import { fromJsonLd, fromMicrodata } from '../structured'
import { cleanText, parseDocument } from '../text'
import { loadFixture } from './fixtures'

const fixture = (name: string): Document => parseDocument(loadFixture(name))

const page = (body: string): Document => parseDocument(`<html><body>${body}</body></html>`)

const ldScript = (json: string): string => `<script type="application/ld+json">${json}</script>`

const jsonLd = (...payloads: unknown[]): Document =>
  page(payloads.map((payload) => ldScript(JSON.stringify(payload))).join(''))

const recipe = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  '@type': 'Recipe',
  name: 'Борщ',
  ...fields
})

const microdata = (inner: string): Document =>
  page(`<div itemscope itemtype="https://schema.org/Recipe">${inner}</div>`)

describe('cleanText', () => {
  it('turns <br> and block tags into line breaks', () => {
    expect(cleanText('один<br>два<br/>три<p>четыре</p><ul><li>пять</li><li>шесть</li></ul>')).toBe(
      'один\nдва\nтри\nчетыре\nпять\nшесть'
    )
  })

  it('decodes entities once', () => {
    expect(cleanText('Соль &amp; перец &laquo;чили&raquo; &#8212; &amp;lt;')).toBe(
      'Соль & перец «чили» — &lt;'
    )
  })

  it('collapses spaces, trims lines and drops empty ones', () => {
    expect(cleanText('  раз \t  два&nbsp;&nbsp;три \r\n\r\n \n  четыре  ')).toBe(
      'раз два три\nчетыре'
    )
  })

  it('strips inline tags without splitting words', () => {
    expect(cleanText('<a href="/x">Кабач<b>ки</b></a>')).toBe('Кабачки')
  })

  it('keeps a bare less-than sign', () => {
    expect(cleanText('температура < 100 градусов')).toBe('температура < 100 градусов')
  })

  it('drops script, style and comment contents', () => {
    expect(cleanText('до<script>alert(1)</script><style>p{}</style><!-- x -->после')).toBe(
      'допосле'
    )
  })

  it.each([
    ['noscript', '<noscript>Включите JavaScript</noscript>'],
    ['template', '<template><p>Шаблон</p></template>'],
    ['svg', '<svg><title>Иконка</title><text>Печать</text></svg>'],
    ['iframe', '<iframe>Видео</iframe>'],
    ['button', '<button>Распечатать</button>'],
    ['select', '<select><option>4 порции</option><option>6 порций</option></select>']
  ])('drops the contents of %s', (_tag, markup) => {
    expect(cleanText(`<p>до</p>${markup}<p>после</p>`)).toBe('до\nпосле')
  })

  it('keeps the newlines of a string that also carries markup', () => {
    expect(cleanText('раз\n<b>два</b>\n<p>три\nчетыре</p>')).toBe('раз\nдва\nтри\nчетыре')
  })

  it('separates table cells', () => {
    expect(cleanText('<table><tr><td>Мясо</td><td>500 г</td></tr></table>')).toBe('Мясо 500 г')
  })

  it('keeps text that follows stray closing tags', () => {
    expect(cleanText('раз</div></body></html><p>два</p>')).toBe('раз\nдва')
  })

  it('survives deeply nested markup', () => {
    expect(cleanText(`${'<div>'.repeat(20_000)}дно`)).toBe('дно')
  })

  it('returns an empty string for empty input', () => {
    expect(cleanText('')).toBe('')
  })
})

describe('parseDocument', () => {
  it.each([
    'itemprop="first" itemProp="second"',
    'itemProp="first" itemprop="second"',
    'ITEMPROP="first" itemProp="second"'
  ])('keeps the first of two casings of an attribute: %s', (attributes) => {
    const doc = page(`<span ${attributes}></span>`)

    expect(doc.querySelector('span')?.getAttribute('itemprop')).toBe('first')
    expect(doc.querySelector('[itemprop~="first"]')).not.toBeNull()
    expect(doc.querySelector('[itemprop~="second"]')).toBeNull()
  })

  it('handles very many attributes on one element quickly', () => {
    const attributes = Array.from({ length: 60_000 }, (_, index) => `itemData${index}`).join(' ')
    const started = performance.now()

    const doc = page(`<span ${attributes}></span>`)

    // Far above the linear cost (well under a second), far below the quadratic one (over ten).
    expect(performance.now() - started).toBeLessThan(5000)
    expect(doc.querySelector('span')?.hasAttribute('itemdata59999')).toBe(true)
  }, 60_000)
})

describe('fromJsonLd on saved pages', () => {
  it('reads the full recipe from gastronom', () => {
    const result = fromJsonLd(fixture('gastronom'))

    expect(result?.name).toBe('Рагу по-провански')
    expect(result?.image?.startsWith('https://images.gastronom.ru/')).toBe(true)
    expect(result?.ingredients).toHaveLength(14)
    expect(result?.ingredients[0]).toBe('Цукини')
    expect(result?.steps).toHaveLength(4)
    expect(result?.steps[0].startsWith('Подготовьте все овощи для рагу')).toBe(true)
  })

  it('reads a body-less recipe from iamcook', () => {
    expect(fromJsonLd(fixture('iamcook'))).toEqual({
      name: 'Тушеная говядина с кабачками',
      image: 'https://img.iamcook.ru/2018/upl/recipes/zen/u-afccb5101ecc0e9b187e62634fe36de0.jpg',
      ingredients: [],
      steps: []
    })
  })
})

describe('fromMicrodata on saved pages', () => {
  it('reads the recipe from 1001eda', () => {
    const result = fromMicrodata(fixture('1001eda'))

    expect(result?.name).toBe('Тушеные кабачки с мясом')
    expect(result?.image).toBe('https://www.1001eda.com/wp-content/uploads/2021/10/DSCN9252.jpg')
    expect(result?.ingredients).toHaveLength(10)
    expect(result?.ingredients[0]).toBe('мясо можно брать то, что у вас есть – 400-500 г')
    expect(result?.steps).toEqual([
      'Мясо хорошо помыть. Овощи помыть, очистить. Лук порезать полукольцами. Морковь натереть на крупной терке. Кабачки порезать крупными кусочками или крупными полукольцами. Молодые кабачки чистить не обязательно.',
      'В казанок налить масло и слегка обжарить мясо (у меня молодая свинина, которая требует недолгой варки). Положить лук и продолжать обжаривать минут пять. Добавить порезанный помидор и морковь. Чуть посолить. Влить примерно стакан кипятка. Прикрыть крышкой. Убавить огонь. Тушить почти до готовности мяса.',
      'Положить кабачки. Перемешать. Помним, что кабачки выделят сок, а потому ориентируйтесь с наличием жидкости сами. Тушить вместе с кабачками минут 10-15. Перед окончанием тушения, всыпать любимые приправы (у меня разные смеси). Проверить на соль. Добавить толченый чеснок. Закрыть крышкой и дать постоять вареву минут 10-15.',
      'Подавать с зеленью, посыпав ею (по желанию).',
      'Приятного аппетита!'
    ])
  })

  it('reads the recipe from windows-1251 povarenok', () => {
    const result = fromMicrodata(fixture('povarenok'))

    expect(result?.name).toBe('Кабачки с мясом в мультиварке')
    expect(result?.image).toBe(
      'https://www.povarenok.ru/data/cache/2014jun/25/28/779859_92771-710x550x.jpg'
    )
    expect(result?.ingredients).toHaveLength(12)
    expect(result?.ingredients[0]).toBe('Мясо (свинина) — 500 г')
    expect(result?.steps).toHaveLength(4)
    expect(result?.steps[2]).toBe('Режем кубиками кабачок, морковь. Добавляем к мясу.')
  })
})

describe('a page without structured data', () => {
  it('yields nothing from russianfood', () => {
    const doc = fixture('russianfood')

    expect(fromJsonLd(doc)).toBeNull()
    expect(fromMicrodata(doc)).toBeNull()
  })
})

describe('fromJsonLd shapes', () => {
  it('finds a recipe inside @graph', () => {
    const doc = jsonLd({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'WebPage', name: 'Страница' }, recipe()]
    })

    expect(fromJsonLd(doc)?.name).toBe('Борщ')
  })

  it('finds a recipe in a top-level array', () => {
    const doc = jsonLd([{ '@type': 'BreadcrumbList' }, recipe()])

    expect(fromJsonLd(doc)?.name).toBe('Борщ')
  })

  it('accepts a list of types', () => {
    const doc = jsonLd(recipe({ '@type': ['Recipe', 'NewsArticle'] }))

    expect(fromJsonLd(doc)?.name).toBe('Борщ')
  })

  it('returns null without a recipe node', () => {
    const doc = jsonLd({ '@type': 'Article' }, [{ '@type': 'WebPage' }], null, 'text', 7)

    expect(fromJsonLd(doc)).toBeNull()
  })

  it.each([
    ['a string', 'https://x.test/a.jpg?w=1&region=2'],
    ['a list of strings', ['https://x.test/a.jpg?w=1&region=2', 'https://x.test/b.jpg']],
    ['an ImageObject', { '@type': 'ImageObject', url: 'https://x.test/a.jpg?w=1&region=2' }],
    ['a list of ImageObjects', [{ url: 'https://x.test/a.jpg?w=1&amp;region=2' }]],
    ['an ImageObject with contentUrl', { contentUrl: ' https://x.test/a.jpg?w=1&region=2 ' }]
  ])('reads the image from %s', (_shape, image) => {
    expect(fromJsonLd(jsonLd(recipe({ image })))?.image).toBe('https://x.test/a.jpg?w=1&region=2')
  })

  it('reports missing fields as empty', () => {
    expect(fromJsonLd(jsonLd({ '@type': 'Recipe', image: [{}] }))).toEqual({
      name: null,
      image: null,
      ingredients: [],
      steps: []
    })
  })

  it('splits instructions given as one string into steps', () => {
    const doc = jsonLd(recipe({ recipeInstructions: 'Нарезать.<br>Сварить.\n\nПодать.' }))

    expect(fromJsonLd(doc)?.steps).toEqual(['Нарезать.', 'Сварить.', 'Подать.'])
  })

  it('reads HowToStep instructions', () => {
    const doc = jsonLd(
      recipe({
        recipeInstructions: [
          { '@type': 'HowToStep', text: '<p>Нарезать</p><p>мелко.</p>' },
          { '@type': 'HowToStep', name: 'Сварить.' },
          { '@type': 'HowToStep' }
        ]
      })
    )

    expect(fromJsonLd(doc)?.steps).toEqual(['Нарезать мелко.', 'Сварить.'])
  })

  it('flattens HowToSection instructions in order', () => {
    const section = (name: string, ...texts: string[]): Record<string, unknown> => ({
      '@type': 'HowToSection',
      name,
      itemListElement: texts.map((text) => ({ '@type': 'HowToStep', text }))
    })
    const doc = jsonLd(
      recipe({ recipeInstructions: [section('Тесто', 'Раз.', 'Два.'), section('Крем', 'Три.')] })
    )

    expect(fromJsonLd(doc)?.steps).toEqual(['Раз.', 'Два.', 'Три.'])
  })

  it('finds a recipe that is the mainEntity of a page', () => {
    const doc = jsonLd({
      '@type': 'WebPage',
      mainEntity: { '@type': 'ItemPage', mainEntity: [{ '@type': 'Person' }, recipe()] }
    })

    expect(fromJsonLd(doc)?.name).toBe('Борщ')
  })

  it('reads JSON-LD whose strings hold raw line breaks and tabs', () => {
    // The escapes are TypeScript's: the JSON source itself holds a raw tab and newline.
    const raw =
      '{"@type": "Recipe", "name": "Борщ\tукраинский", "recipeIngredient": ["Свёкла\n2 шт"]}'
    const doc = page(ldScript(raw))

    expect(fromJsonLd(doc)).toMatchObject({
      name: 'Борщ украинский',
      ingredients: ['Свёкла 2 шт']
    })
  })

  it('skips a malformed script and reads a later one', () => {
    const doc = page(ldScript('{"@type": "Recipe",') + ldScript(JSON.stringify(recipe())))

    expect(fromJsonLd(doc)?.name).toBe('Борщ')
  })

  it('drops lines that only label a step', () => {
    const doc = jsonLd(
      recipe({
        recipeInstructions: [
          'Шаг 1\nНарезать.',
          { '@type': 'HowToStep', text: '<b>Step #2.</b><p>Сварить.</p>' },
          { '@type': 'HowToStep', name: 'Шаг 3' },
          { '@type': 'HowToStep', name: 'Шаг 4', text: 'Подать.' }
        ]
      })
    )

    expect(fromJsonLd(doc)?.steps).toEqual(['Нарезать.', 'Сварить.', 'Подать.'])
  })

  it('strips markup and entities from JSON-LD strings', () => {
    const doc = jsonLd(
      recipe({
        name: 'Борщ&nbsp;<br>домашний',
        recipeIngredient: ['Сахар&nbsp;— 2 <b>ст.</b> л.', '  ', 5],
        recipeInstructions: [{ text: 'Добавить <a href="/s">сахар</a>&nbsp;&amp;<br>соль.' }]
      })
    )

    expect(fromJsonLd(doc)).toEqual({
      name: 'Борщ домашний',
      image: null,
      ingredients: ['Сахар — 2 ст. л.'],
      steps: ['Добавить сахар & соль.']
    })
  })
})

describe('fromMicrodata shapes', () => {
  it('ignores properties of nested scopes', () => {
    const doc = microdata(`
      <div itemprop="author" itemscope itemtype="https://schema.org/Person">
        <span itemprop="name">Автор</span><img itemprop="image" src="/author.jpg">
      </div>
      <h1 itemprop="name headline">Борщ</h1>
      <meta itemprop="image" content="/dish.jpg">
    `)

    expect(fromMicrodata(doc)).toMatchObject({ name: 'Борщ', image: '/dish.jpg' })
  })

  it('does not take the name, image or ingredients of a step', () => {
    const step = `
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep">
        <span itemprop="name">Нарезка</span><img itemprop="image" src="/step1.jpg">
        <span itemprop="recipeIngredient">лишнее</span><span itemprop="text">Нарезать.</span>
      </div>
    `
    const withHeading = microdata(
      `${step}<h1 itemprop="name">Борщ</h1><img itemprop="image" src="/dish.jpg">`
    )

    expect(fromMicrodata(withHeading)).toEqual({
      name: 'Борщ',
      image: '/dish.jpg',
      ingredients: [],
      steps: ['Нарезать.']
    })
    expect(fromMicrodata(microdata(step))).toEqual({
      name: null,
      image: null,
      ingredients: [],
      steps: ['Нарезать.']
    })
  })

  it('reads instructions marked inside a step scope', () => {
    const doc = microdata(`
      <div itemscope itemtype="https://schema.org/HowToStep">
        <span itemprop="recipeInstructions">Раз.</span>
      </div>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Раз.'])
  })

  it('matches microdata attribute names regardless of case', () => {
    const doc = page(`
      <div itemScope itemType="https://schema.org/Recipe">
        <div itemProp="author" itemScope itemType="https://schema.org/Person">
          <span itemProp="name">Автор</span>
        </div>
        <h1 itemProp="name">Борщ</h1>
        <img ITEMPROP="image" src="/dish.jpg">
        <span itemProp="recipeIngredient">Свёкла</span>
        <div itemProp="recipeInstructions" itemScope itemType="https://schema.org/HowToStep">
          <span itemProp="text">Сварить.</span>
        </div>
      </div>
    `)

    expect(fromMicrodata(doc)).toEqual({
      name: 'Борщ',
      image: '/dish.jpg',
      ingredients: ['Свёкла'],
      steps: ['Сварить.']
    })
  })

  it('takes the first image that has an address', () => {
    const doc = microdata(`
      <div itemprop="image"></div>
      <link itemprop="image" href="/first.jpg">
      <img itemprop="image" src="/second.jpg">
    `)

    expect(fromMicrodata(doc)?.image).toBe('/first.jpg')
  })

  it.each([
    ['a url meta', '<meta itemprop="url" content="/object.jpg">'],
    ['a contentUrl link', '<link itemprop="contentUrl" href="/object.jpg">'],
    ['a url image', '<img itemprop="url contentUrl" src="/object.jpg">']
  ])('reads the address of an ImageObject scope from %s', (_shape, inner) => {
    const doc = microdata(`
      <div itemprop="image" itemscope itemtype="https://schema.org/ImageObject">
        <meta itemprop="width" content="800">${inner}
      </div>
    `)

    expect(fromMicrodata(doc)?.image).toBe('/object.jpg')
  })

  it('falls back to the legacy ingredients property', () => {
    const doc = microdata(`
      <span itemprop="ingredients">Свёкла
        — 2 шт.</span>
      <meta itemprop="ingredients" content="Вода">
    `)

    expect(fromMicrodata(doc)?.ingredients).toEqual(['Свёкла — 2 шт.', 'Вода'])
  })

  it('prefers recipeIngredient over the legacy property', () => {
    const doc = microdata(`
      <span itemprop="ingredients">старое</span><span itemprop="recipeIngredient">новое</span>
    `)

    expect(fromMicrodata(doc)?.ingredients).toEqual(['новое'])
  })

  it('reads HowToStep scopes, including those inside a section', () => {
    const doc = microdata(`
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToSection">
        <h2 itemprop="name">Тесто</h2>
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">
          <b>Шаг 1</b><span itemprop="text">Раз.</span>
        </div>
        <div itemprop="itemListElement" itemscope itemtype="https://schema.org/HowToStep">Два.</div>
      </div>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep">
        <span itemprop="text">Три.</span>
      </div>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Раз.', 'Два.', 'Три.'])
  })

  it('reads one step per list item or paragraph', () => {
    const doc = microdata(`
      <ol itemprop="recipeInstructions">
        <li>Нарезать<br>мелко.</li>
        <li><img src="/s.jpg"></li>
        <li>Сварить.</li>
      </ol>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Нарезать мелко.', 'Сварить.'])
  })

  it('reads one step per element when each carries the property', () => {
    const doc = microdata(`
      <p itemprop="recipeInstructions">Раз.</p><p itemprop="recipeInstructions">Два.</p>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Раз.', 'Два.'])
  })

  it('splits mixed content on line breaks without losing any of it', () => {
    const doc = microdata(`
      <div itemprop="recipeInstructions"><div>Раз.</div><p>Два.</p>Три.<br>Четыре.</div>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Раз.', 'Два.', 'Три.', 'Четыре.'])
  })

  it('does not split a sentence where the page source wraps', () => {
    const doc = microdata(`
      <div itemprop="recipeInstructions"><div><p>Нарезать лук
        мелко и обжарить.</p></div></div>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual(['Нарезать лук мелко и обжарить.'])
  })

  it('splits wrapped markup only at <br> and block tags', () => {
    const doc = microdata(`
      <div itemprop="recipeInstructions">Нарезать
        <b>лук</b>
        мелко.<br>Обжарить
        до золотистого.<div>Подать.</div></div>
    `)

    expect(fromMicrodata(doc)?.steps).toEqual([
      'Нарезать лук мелко.',
      'Обжарить до золотистого.',
      'Подать.'
    ])
  })

  it.each(['Шаг 1', 'ШАГ №2:', 'шаг № 3 .', 'Шаг4)', 'Step 5', 'step #6:'])(
    'drops the bare step label "%s"',
    (label) => {
      const doc = microdata(`
        <div itemprop="recipeInstructions"><div>${label}</div><div>Нарезать.</div></div>
        <ol itemprop="recipeInstructions"><li><b>${label}</b><p>Сварить.</p></li><li>${label}</li></ol>
        <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep">
          <h3>${label}</h3><p>Подать.</p>
        </div>
      `)

      expect(fromMicrodata(doc)?.steps).toEqual(['Нарезать.', 'Сварить.', 'Подать.'])
    }
  )

  it('keeps sentences that merely begin with a step label', () => {
    const doc = microdata(`<div itemprop="recipeInstructions">Шаг 1: нарезать.
      Шаг за шагом.
      Step 2 minutes.</div>`)

    expect(fromMicrodata(doc)?.steps).toEqual([
      'Шаг 1: нарезать.',
      'Шаг за шагом.',
      'Step 2 minutes.'
    ])
  })

  it('splits plain text instructions on newlines', () => {
    const doc = microdata('<div itemprop="recipeInstructions">Раз.\nДва.</div>')

    expect(fromMicrodata(doc)?.steps).toEqual(['Раз.', 'Два.'])
  })

  it('reports missing fields as empty', () => {
    expect(fromMicrodata(microdata(''))).toEqual({
      name: null,
      image: null,
      ingredients: [],
      steps: []
    })
  })

  it('ignores other item types', () => {
    const doc = page('<div itemscope itemtype="https://schema.org/RecipeBook"></div>')

    expect(fromMicrodata(doc)).toBeNull()
  })
})
