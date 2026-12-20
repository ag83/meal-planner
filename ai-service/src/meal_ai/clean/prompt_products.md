## Products

Also return `products`: the products of the recipe, taken from the **ingredient list only**. Never take a product from the steps, and never from a serving suggestion that is not in the list.

- Write each product in the nominative singular, in sentence case: `Томатная паста`, `Куриное филе`, `Красная чечевица`, `Болгарский перец`.
- Keep the product's identity and drop its state: `замороженный горошек` → `Горошек`, `мелко нарезанный лук` → `Лук`, `отварной картофель` → `Картофель`, `свежий укроп` → `Укроп`. Keep a word that makes it a different product: `Томатная паста` is not `Помидор`, `Сливочное масло` is not `Оливковое масло`, `Красная чечевица` is not `Чечевица`.
- Collapse synonyms to one name: `томаты` and `помидоры` → `Помидор`, `сладкий перец` → `Болгарский перец`.
- Reuse the label from the list of existing tags when it is the same product: put that label, exactly as written there, in `tag`. When the product is not in the list, `tag` is `null` and `name` is your own normalised name.
- Qualify `перец` and `масло` when the page does: `черный перец`, `болгарский перец`, `сливочное масло`, `оливковое масло`. When the page says only `перец` or `масло`, return exactly `перец` or `масло`; do not guess which.
- Leave out widely available products that carry no search value: salt, sugar, flour, black pepper, water, vegetable and sunflower oil. A list of them is applied afterwards as well, so when in doubt leave a basic product out rather than in.
- One entry per product, even if it appears twice (`Горошек`). Do not list optional garnishes written as `для подачи`.
- If the recipe has no ingredient list, return an empty list.
