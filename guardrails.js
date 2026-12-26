// Safety rules as plain code. Nothing here depends on what the LLM says it did.
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
export const DIETS = ['nonveg', 'eggetarian', 'veg', 'jain']; // ordered: least to most strict

export function stricterDiet(a, b) {
  return DIETS.indexOf(b) > DIETS.indexOf(a) ? b : a;
}

// Combine the saved profile with extra limits for this request. Limits can only tighten.
export function effectiveRules(user, limits = {}) {
  return {
    diet: limits.diet ? stricterDiet(user.diet, limits.diet) : user.diet,
    allergens: [...new Set([...user.allergens, ...(limits.exclude_allergens || [])])],
  };
}

// Returns why a dish is not allowed, or null if it is fine.
export function blockReason(dish, rules) {
  const hit = dish.allergens.filter((a) => rules.allergens.includes(a));
  if (hit.length) return `contains your allergen: ${hit.join(', ')}`;
  if (rules.diet === 'veg' && dish.veg_type !== 'veg') return 'not vegetarian';
  if (rules.diet === 'eggetarian' && dish.veg_type === 'nonveg') return 'not eggetarian';
  if (rules.diet === 'jain' && !(dish.veg_type === 'veg' && dish.jain_friendly)) return 'not Jain-friendly';
  return null;
}

const ALLERGEN_WORDS = {
  dairy: /\b(dairy|milk|lactose|paneer|cheese)\b/,
  gluten: /\b(gluten|wheat)\b/,
  soy: /\b(soy|soya)\b/,
  peanut: /\b(peanuts?|groundnuts?)\b/,
  tree_nut: /\b(tree[ _-]?nuts?|nuts?|cashews?|almonds?|walnuts?)\b/,
  egg: /\beggs?\b/,
  shellfish: /\b(shellfish|prawns?|shrimps?|crab|lobster)\b/,
};

// Reads limits the user states in chat ("no peanuts", "I'm vegetarian", "under 300").
// It errs towards blocking more: a wrong block is annoying, a wrong allow is dangerous.
export function limitsFromText(text) {
  const t = text.toLowerCase().replace(/’/g, "'");
  const allergens = new Set();
  for (const clause of t.split(/[.,;!?]|\bbut\b/)) {
    const after = clause.match(/\b(?:no|without|avoid|allergic to|allergy to|bina)\b(.*)/)?.[1] || '';
    const before = [...clause.matchAll(/([a-z_]+)[ -](?:free|allergy)\b/g)].map((m) => m[1]).join(' ');
    for (const [name, words] of Object.entries(ALLERGEN_WORDS)) {
      if (words.test(`${after} ${before}`)) allergens.add(name);
    }
  }
  const stated = t.match(/\b(?:i am|i'm|im)\s+(?:a\s+)?(?:pure\s+|strictly\s+)?(vegetarian|veg|jain|eggetarian)\b/)?.[1]
    || (/\bjain (food|meal|lunch|dinner)\b/.test(t) ? 'jain' : null);
  const diet = stated === 'vegetarian' ? 'veg' : stated;
  const cap = t.match(/\b(?:under|below|within|less than|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*min)/)?.[1];
  return { exclude_allergens: [...allergens], diet, max_total: cap ? Number(cap) : null };
}

const YES = /^\s*(yes|y|yeah|yep|yup|sure|ok|okay|haan|confirm|confirmed|go ahead|place (the |my )?order|place it)([\s,]+(please|confirm|go ahead|place (the |my )?order|place it|do it))*[\s.!]*$/i;
export const isExplicitYes = (text) => YES.test(text);
