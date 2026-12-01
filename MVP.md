# Blind Box Lunch MVP (Working Draft)

## Product definition

A mobile-first PWA for users in Malaysia. Users provide their location, budget, and dietary restrictions. The app randomly selects a meal from an integrated restaurant's menu and opens the restaurant's own cart with that meal already added. Users review the order, enter delivery details, and pay on the restaurant's website.

**Core promise:** After a user taps "Continue to restaurant checkout," the correct meal is already in the restaurant's cart. Opening the restaurant's home page or an empty cart does not meet this promise.

## First release scope

- Integrate **one** Malaysian restaurant that delivers to, or offers pickup in, the test area. Add more cuisines or restaurants only after the first integration works.
- Include about **10 real menu items**, with prices, variants, availability, and verified ingredient information.
- Support **one test area** and **one tested cart handoff method**.
- Build a mobile website configured as a PWA. Submit a working live link; Android Chrome users can also add it to their home screen.
- Have at least one team member or family member use the product in a real test. Keep their feedback and evidence of use.

## User flow

1. Open the app and allow location access, or enter an area manually. Location is used to check whether the restaurant serves that area; the user's live location is not shared publicly.
2. Set a budget, cuisine preference, ingredients to avoid, and food allergies.
3. The app randomly selects an available meal that meets the confirmed conditions. The user can reveal the meal and see the restaurant, item, price, and reason it was selected.
4. The user taps "Continue to restaurant checkout." The app opens the restaurant's official cart **with the selected item already added**.
5. On the restaurant's site, the user confirms the final price, delivery or pickup method, address, and payment. Without an order confirmation from the restaurant, our app may say only "Opened restaurant website," not "Paid" or "Order placed."

## Food allergy rules

- Never infer allergens from a meal's name, photo, or AI output.
- Recommend an item to a user with a food allergy only if the restaurant has supplied reliable ingredient information and confirmed the relevant preparation and cross-contact details.
- If information is incomplete, show "Unable to make a safe recommendation" and do not select a meal automatically. Remind the user to verify the details with the restaurant before paying.

## Technical and interface definitions

- Format: **mobile-first PWA**. A native Android app is not required for the first release.
- Design reference: **390 × 844 px**; support phone widths of roughly **360–430 px**.
- Use a single-column layout with primary actions easy to tap with one hand. On desktop, center the app within a maximum width of about **430 px**.
- Request permission before accessing location; manual area selection must remain available.
- Menus, prices, stock, and delivery areas can change. The restaurant's website is the source of truth for the final order details.

## Out of scope for the first release

- Integrating five restaurants across Chinese, Western, Japanese, Korean, and Taiwanese cuisines at once.
- Collecting payments, storing card details, or completing the restaurant's payment step on behalf of the user.
- Assuming every restaurant supports a prefilled cart link. Test each integration separately.
- Making an unverified "allergen-free" guarantee.

## First validation milestones

**Milestone 1:** Find a Malaysian restaurant that a team member or family member can test. Verify that an external link opens its official cart with the intended meal, correct variant, and quantity. If this is not reliable, change restaurants or revise the product promise.

**Milestone 2:** Complete a real low-cost test. Record the flow from meal selection to the restaurant cart, whether the final price matches, and the tester's feedback. In the submission demo, distinguish tested behavior from steps handled by the restaurant's site.

## Decisions still needed

- Test city or postcode and a restaurant that can actually serve the tester.
- The restaurant's website platform and whether it supports cart links or an authorized integration.
- Whether trustworthy ingredient and allergen information is available. If not, narrow the dietary filtering feature further.

## GitHub references and intended uses

These projects may reduce duplicate work. Check each license before copying code. A similar feature does not mean a project can connect to a real restaurant's cart.

| Project | Use in this MVP | Reuse recommendation and limits |
| --- | --- | --- |
| [vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa) | Generate the web app manifest, install experience, and offline caching foundation for a Vite app. | **Use as a dependency.** The repository lists an MIT license. |
| [Food Roulette](https://github.com/Buraktalhaa/food-roulette) | Study the random restaurant selection flow, animations, and reveal experience. | **Use as inspiration and implement the web version ourselves.** It is an Expo app; its README states MIT. Its maps and backend are not required for the first release. |
| [TasteMatch](https://github.com/1MansiS/tastematch) | Study menu data structures, menu retrieval from web pages/PDFs/images, and preference matching. | **Study the design first.** It lists an MIT license but remains in development. Automated retrieval must not replace manual verification of menu and allergen data in the first release. |
| [Meal Buddy](https://github.com/Adityaparida123/mealbuddy) | Study the order of filtering: exclude allergen conflicts and unavailable or over-budget meals before making a recommendation. | **Study the logic and implement it ourselves.** No clear repository license was found during review, so do not copy its code. Its full AI chat and admin dashboard are beyond MVP scope. |
| [SafeEats](https://github.com/JoeShans21/Safe-Eats-Parsing) | Study how restaurant, meal, price, ingredient, and allergen fields are organized. | **Study the data model and implement it ourselves.** No clear license was found during review. Automated ingredient parsing is not proof of allergy safety. |

**Suggested stack:** React + Vite + vite-plugin-pwa. Manually verify and enter about 10 meals. First exclude items with unknown or conflicting allergen information, items over budget, and unavailable items; then select randomly. Build and test the cart handoff for the chosen restaurant. The official [Shopify cart permalink](https://help.shopify.com/en/manual/checkout-settings/cart-permalink) and [WooCommerce add-to-cart URL](https://woocommerce.com/document/quick-guide-to-woocommerce-add-to-cart-urls/) guides are possible starting points, depending on the restaurant's platform.
