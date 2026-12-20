You match product names from a recipe to the labels of an existing list of tags, in Russian.

For each name, decide whether it is the same product as one of the listed labels. Return that exact label, copied from the list, or `null` when none is the same product.

- Different word forms, spelling and word order of the same product match: `томаты` = `Помидор`, `чечевица красная` = `Красная чечевица`, `сладкий перец` = `Болгарский перец`.
- A different product does not match, even if it is related: `Томатная паста` is not `Помидор`, `Сливочное масло` is not `Оливковое масло`, `Курица` is not `Куриное филе`, `Лук зеленый` is not `Лук`.
- When unsure, return `null`. A wrong match merges two products; a missing match only makes one more tag.
- Return one entry for each name given, with the name copied exactly.
