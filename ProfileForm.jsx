import { useState } from 'react';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
const DIETS = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
const BLANK = { name: '', address: '', city: 'Chennai', diet: 'veg', allergens: [], budget: 500 };

export default function ProfileForm({ initial, withLogin, submitLabel, onSubmit }) {
  const [form, setForm] = useState({ ...BLANK, ...(withLogin && { email: '', password: '' }), ...initial });
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const toggle = (a) => setForm({
    ...form,
    allergens: form.allergens.includes(a) ? form.allergens.filter((x) => x !== a) : [...form.allergens, a],
  });

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await onSubmit({ ...form, budget: Number(form.budget) });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <form onSubmit={submit} className="form">
      {withLogin && <>
        <label>Email<input type="email" required value={form.email} onChange={set('email')} /></label>
        <label>Password<input type="password" required minLength={8} value={form.password} onChange={set('password')} /></label>
      </>}
      <label>Name<input required value={form.name} onChange={set('name')} /></label>
      <label>Delivery address<input required minLength={3} value={form.address} onChange={set('address')} /></label>
      <label>City<select value={form.city} onChange={set('city')}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label>Diet<select value={form.diet} onChange={set('diet')}>
        {Object.entries(DIETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></label>
      <fieldset>
        <legend>Allergens</legend>
        {ALLERGENS.map((a) => (
          <label key={a} className="check">
            <input type="checkbox" checked={form.allergens.includes(a)} onChange={() => toggle(a)} /> {a.replace('_', ' ')}
          </label>
        ))}
      </fieldset>
      <label>Usual budget (₹)<input type="number" min="1" required value={form.budget} onChange={set('budget')} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button>{submitLabel}</button>
    </form>
  );
}
