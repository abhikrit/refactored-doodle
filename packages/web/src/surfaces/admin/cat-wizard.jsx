// nopCommerce administration (vendors) - the guided listing wizard (PRD-CAT-038, section 11.1).
//
// The steps and the fields come from the category the seller chooses, so a seller is asked for
// exactly what that category needs, and the listing exists as a draft from the first save.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Button, Citation, Field, Input, KeyValue, Panel, Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const STEP_LABELS = {
  category: 'What it is',
  identification: 'Name and description',
  attributes: 'Details',
  pricing: 'Price',
  media: 'Pictures',
  compliance: 'Papers',
  tax: 'Tax',
};

const FIELD_LABELS = {
  categoryIds: 'Category',
  name: 'Product name',
  sku: 'Product code',
  gtin: 'GTIN',
  shortDescription: 'Short description',
  fullDescription: 'Full description',
  price: 'Price',
  pictures: 'Pictures',
  taxCategoryId: 'Tax category',
  stockQuantity: 'Stock',
};

export function SellerListingWizard() {
  const [steps, setSteps] = useState(null);
  const [categories, setCategories] = useState([]);
  const [taxCategories, setTaxCategories] = useState([]);
  const [sessionKey, setSessionKey] = useState(null);
  const [step, setStep] = useState('category');
  const [values, setValues] = useState({});
  const [completed, setCompleted] = useState([]);
  const [productId, setProductId] = useState(null);
  const [notice, setNotice] = useState(null);

  const loadSteps = useCallback((categoryId) => {
    api.get(`/catalogue/wizard/steps${categoryId ? `?categoryId=${categoryId}` : ''}`)
      .then(setSteps)
      .catch(() => setSteps({ steps: [] }));
  }, []);

  useEffect(() => {
    loadSteps(null);
    api.get('/catalogue/categories')
      .then((d) => setCategories(Array.isArray(d) ? d : (d.categories ?? [])))
      .catch(() => setCategories([]));
    api.get('/catalogue/tax-categories').then((d) => setTaxCategories(d.categories ?? [])).catch(() => setTaxCategories([]));
  }, [loadSteps]);

  const save = async () => {
    const res = await api.post('/catalogue/wizard/step', { sessionKey, step, values })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.session) {
      setSessionKey(res.session.sessionKey);
      setCompleted(res.session.completedSteps ?? []);
      setProductId(res.productId ?? null);
    }
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'That step is not finished.' });
      return;
    }
    setNotice({ tone: 'success', text: 'Saved. Your listing is kept as a draft as you go.' });
    if ((values.categoryIds ?? []).length > 0) loadSteps(values.categoryIds[0]);
    if (res.next) setStep(res.next);
  };

  const submit = async () => {
    const res = await api.post(`/catalogue/wizard/${sessionKey}/submit`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.submitted === true
      ? { tone: 'success', text: `Sent for review. It is in ${res.queue ?? 'the review queue'}.` }
      : { tone: 'warning', text: res.message ?? 'It could not be sent for review yet.' });
  };

  if (!steps) return <AdminPage title="New listing"><Spinner /></AdminPage>;

  const current = steps.steps.find((s) => s.step === step) ?? steps.steps[0];
  const order = steps.steps.map((s) => s.step);

  return (
    <AdminPage
      title="New listing"
      intro="One step at a time. We ask only for what this kind of product needs, and keep your work as you go."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Where you are" bodyClass="p-3">
        <div className="flex flex-wrap gap-2">
          {order.map((id) => (
            <Button
              key={id}
              size="sm"
              variant={id === step ? 'primary' : 'default'}
              onClick={() => setStep(id)}
            >
              {`${STEP_LABELS[id] ?? id}${completed.includes(id) ? ' - done' : ''}`}
            </Button>
          ))}
        </div>
        {productId && (
          <p className="mt-2 text-[12px] text-nop-muted">
            Your listing is saved as a draft. You can leave and come back.
          </p>
        )}
      </Panel>

      <Panel title={STEP_LABELS[current?.step] ?? 'This step'}>
        {(current?.fields ?? []).length === 0 && (
          <p className="text-[13px] text-nop-muted">Nothing is needed here for this kind of product.</p>
        )}
        {(current?.fields ?? []).map((field) => {
          const label = FIELD_LABELS[field.field] ?? field.field;
          if (field.field === 'categoryIds') {
            return (
              <Field key={field.field} label={label} required={field.required}>
                <Select
                  value={(values.categoryIds ?? [])[0] ?? ''}
                  onChange={(e) => setValues({
                    ...values, categoryIds: e.target.value === '' ? [] : [Number(e.target.value)],
                  })}
                >
                  <option value="">choose one</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            );
          }
          if (field.field === 'taxCategoryId') {
            return (
              <Field key={field.field} label={label} required={field.required}>
                <Select
                  value={values.taxCategoryId ?? ''}
                  onChange={(e) => setValues({ ...values, taxCategoryId: e.target.value })}
                >
                  <option value="">none</option>
                  {taxCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            );
          }
          if (field.field === 'pictures') {
            return (
              <Alert key={field.field} tone="info">
                Pictures are added on the listing itself. Save this step, then open your draft and add them.
              </Alert>
            );
          }
          if (field.field === 'fullDescription') {
            return (
              <Field key={field.field} label={label} required={field.required}>
                <Textarea
                  rows={4}
                  value={values[field.field] ?? ''}
                  onChange={(e) => setValues({ ...values, [field.field]: e.target.value })}
                />
              </Field>
            );
          }
          return (
            <Field key={field.field} label={label} required={field.required}>
              <Input
                value={values[field.field] ?? ''}
                onChange={(e) => setValues({ ...values, [field.field]: e.target.value })}
              />
            </Field>
          );
        })}
        <div className="flex gap-2">
          <Button variant="brand" onClick={save}>Save and continue</Button>
          {sessionKey && <Button onClick={submit}>Send for review</Button>}
        </div>
        <Citation className="mt-3">
          A step with something missing is not left until it is filled in, and sending the listing for review runs
          exactly the checks the full product form runs.
        </Citation>
      </Panel>

      {steps.fromSchema && (
        <Panel title="What this category needs">
          <KeyValue rows={[
            ['Category', steps.fromSchema.category],
            ['Fields it asks for', (steps.fromSchema.requiredFields ?? []).join(', ') || 'nothing in particular'],
            ['Details it asks for', (steps.fromSchema.requiredAttributes ?? []).join(', ') || 'nothing in particular'],
          ]}
          />
        </Panel>
      )}
    </AdminPage>
  );
}
