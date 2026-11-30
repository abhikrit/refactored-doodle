// nopCommerce administration - what a listing must contain (batch B of PRD-CAT section 11.1):
//
//   Product edit tabs: specifications, attributes, media, languages, quality, audit
//                                          CAT-004, CAT-005, CAT-016, CAT-017, CAT-032
//   Category schemas and schema approval   CAT-005
//
// The tabs sit on the native product edit page; the schema page is new, because nopCommerce has no
// per-category required set.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel,
  Select, Spinner, Textarea,
} from '../../ui/nop/kit.jsx';

const money = (n) => (n === null || n === undefined ? '-' : Number(n).toFixed(2));

/* ============================================================ CAT-004 specifications ===== */

/** The values that describe a product: an option from a list, or a line of text. */
export function SpecificationsTab({ productId }) {
  const [attributes, setAttributes] = useState(null);
  const [onProduct, setOnProduct] = useState(null);
  const [notice, setNotice] = useState(null);
  const [newAttribute, setNewAttribute] = useState({ name: '', options: '', localizedNames: '' });
  const [form, setForm] = useState({
    specificationAttributeId: '', optionId: '', customValue: '', allowFiltering: true, showOnProductPage: true,
  });

  const load = useCallback(() => {
    api.get('/catalogue/specification-attributes').then(setAttributes).catch(() => setAttributes([]));
    api.get(`/catalogue/products/${productId}/specifications`)
      .then(setOnProduct)
      .catch(() => setOnProduct({ specifications: [] }));
  }, [productId]);
  useEffect(load, [load]);

  const chosen = (attributes ?? []).find((a) => String(a.id) === String(form.specificationAttributeId));
  const options = chosen?.options ?? [];

  const addAttribute = async () => {
    const localized = {};
    for (const pair of newAttribute.localizedNames.split(',').map((p) => p.trim()).filter(Boolean)) {
      const [languageId, value] = pair.split(':').map((p) => p.trim());
      if (languageId) localized[languageId] = value ?? '';
    }
    const res = await api.post('/catalogue/specification-attributes', {
      name: newAttribute.name,
      options: newAttribute.options.split(',').map((o) => o.trim()).filter(Boolean),
      localizedNames: localized,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Added. It can now be set on any product.' }
      : { tone: 'warning', text: res.message ?? 'It was not added.' });
    if (res.ok === true) setNewAttribute({ name: '', options: '', localizedNames: '' });
    load();
  };

  const setValue = async () => {
    const res = await api.post(`/catalogue/products/${productId}/specifications`, {
      specificationAttributeId: Number(form.specificationAttributeId),
      optionId: form.optionId === '' ? null : Number(form.optionId),
      customValue: form.customValue === '' ? null : form.customValue,
      allowFiltering: form.allowFiltering,
      showOnProductPage: form.showOnProductPage,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved on this product.' }
      : { tone: 'warning', text: res.message ?? 'It was not saved.' });
    setForm({
      specificationAttributeId: '', optionId: '', customValue: '', allowFiltering: true, showOnProductPage: true,
    });
    load();
  };

  if (!attributes || !onProduct) return <Spinner />;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="On this product" bodyClass={(onProduct.specifications ?? []).length === 0 ? '' : 'p-0'}>
        {(onProduct.specifications ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing describes this product yet.</p>
          : (
            <Grid
              columns={[
                { key: 'name', header: 'What it is' },
                { key: 'value', header: 'Value' },
                {
                  key: 'allowFiltering',
                  header: 'In the filters',
                  render: (s) => (s.allowFiltering ? <Badge tone="green">yes</Badge> : 'no'),
                },
                {
                  key: 'showOnProductPage',
                  header: 'On the page',
                  render: (s) => (s.showOnProductPage === false ? 'no' : 'yes'),
                },
              ]}
              rows={onProduct.specifications}
              rowKey={(s) => `${s.specificationAttributeId}-${s.optionId ?? s.value}`}
            />
          )}
        <Citation className="mt-3">
          A value marked for the filters is offered as a filter on the category and search pages, and a shopper who
          picks it sees only the products that carry it.
        </Citation>
      </Panel>

      <Panel title="Set a value on this product">
        <Field label="Which attribute" required>
          <Select
            value={form.specificationAttributeId}
            onChange={(e) => setForm({ ...form, specificationAttributeId: e.target.value, optionId: '' })}
          >
            <option value="">choose one</option>
            {attributes.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        {options.length > 0 && (
          <Field label="Which value">
            <Select value={form.optionId} onChange={(e) => setForm({ ...form, optionId: e.target.value })}>
              <option value="">choose one</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Or a line of text" hint="For handling notes and anything a fixed list does not cover.">
          <Input value={form.customValue} onChange={(e) => setForm({ ...form, customValue: e.target.value })} />
        </Field>
        <div className="mb-3">
          <Checkbox
            label="Offer this value in the filters"
            checked={form.allowFiltering}
            onChange={(e) => setForm({ ...form, allowFiltering: e.target.checked })}
          />
        </div>
        <div className="mb-3">
          <Checkbox
            label="Show it on the product page"
            checked={form.showOnProductPage}
            onChange={(e) => setForm({ ...form, showOnProductPage: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={setValue} disabled={form.specificationAttributeId === ''}>Save the value</Button>
      </Panel>

      <Panel title="Add an attribute to the shop" subtitle="Available to every product once it exists">
        <Field label="Name" required>
          <Input value={newAttribute.name} onChange={(e) => setNewAttribute({ ...newAttribute, name: e.target.value })} />
        </Field>
        <Field label="Options" hint="Separated by commas. Leave empty for an attribute staff type into.">
          <Input value={newAttribute.options} onChange={(e) => setNewAttribute({ ...newAttribute, options: e.target.value })} />
        </Field>
        <Field label="Names in other languages" hint="For example 2:Asili - the language number, then the name.">
          <Input
            value={newAttribute.localizedNames}
            onChange={(e) => setNewAttribute({ ...newAttribute, localizedNames: e.target.value })}
          />
        </Field>
        <Button onClick={addAttribute} disabled={newAttribute.name === ''}>Add</Button>
      </Panel>
    </div>
  );
}

/* ============================================================ CAT-004 the choices ======== */

/** The options a shopper picks, and what each does to the price and the weight. */
export function AttributesTab({ productId }) {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [chosen, setChosen] = useState({});
  const [preview, setPreview] = useState(null);
  const [form, setForm] = useState({ name: '', isRequired: false, values: 'name|price|weight' });

  const load = useCallback(() => {
    api.get(`/catalogue/product-attributes/${productId}`)
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message }));
  }, [productId]);
  useEffect(load, [load]);

  const add = async () => {
    const values = form.values.split('\n').map((line) => line.trim()).filter(Boolean)
      .filter((line) => line !== 'name|price|weight')
      .map((line) => {
        const [name, price, weight] = line.split('|').map((p) => p.trim());
        const percentage = String(price ?? '').endsWith('%');
        return {
          name,
          priceAdjustment: Number(String(price ?? '0').replace('%', '') || 0),
          priceAdjustmentUsePercentage: percentage,
          weightAdjustment: Number(weight ?? 0),
        };
      });
    const res = await api.post('/catalogue/product-attributes', {
      productId: Number(productId),
      name: form.name,
      isRequired: form.isRequired,
      values,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Added to this product.' }
      : { tone: 'warning', text: res.message ?? 'It was not added.' });
    if (res.ok === true) setForm({ name: '', isRequired: false, values: 'name|price|weight' });
    load();
  };

  const check = async (next) => {
    setChosen(next);
    const res = await api.post(`/catalogue/products/${productId}/price-with-attributes`, {
      chosenValueIds: Object.values(next).filter((v) => v !== '').map(Number),
    }).catch(() => null);
    setPreview(res);
  };

  if (!view) return <Spinner />;
  if (view.ok !== true) return <Alert tone="warning">{view.message}</Alert>;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {(view.attributes ?? []).length === 0
        ? <Alert tone="info">This product has no options for a shopper to pick.</Alert>
        : (view.attributes ?? []).map((a) => (
          <Panel key={a.mappingId} title={a.name} subtitle={a.isRequired ? 'a shopper must choose' : 'a shopper may choose'} bodyClass="p-0">
            <Grid
              columns={[
                { key: 'name', header: 'Value' },
                {
                  key: 'priceAdjustment',
                  header: 'Price change',
                  render: (v) => (v.priceAdjustmentUsePercentage
                    ? `${v.priceAdjustment}% of the price`
                    : money(v.priceAdjustment)),
                },
                { key: 'weightAdjustment', header: 'Weight change', render: (v) => v.weightAdjustment },
              ]}
              rows={a.values}
              rowKey={(v) => v.valueId}
            />
          </Panel>
        ))}

      {(view.attributes ?? []).length > 0 && (
        <Panel title="What a shopper would see" subtitle="Pick values and watch the price and the weight change">
          {(view.attributes ?? []).map((a) => (
            <Field key={a.mappingId} label={a.name}>
              <Select
                value={chosen[a.mappingId] ?? ''}
                onChange={(e) => check({ ...chosen, [a.mappingId]: e.target.value })}
              >
                <option value="">none</option>
                {a.values.map((v) => <option key={v.valueId} value={v.valueId}>{v.name}</option>)}
              </Select>
            </Field>
          ))}
          {preview?.ok === true && (
            <KeyValue rows={[
              ['Price', `${money(preview.basePrice)} becomes ${money(preview.price)}`],
              ['Weight', `${preview.baseWeight} becomes ${preview.weight}`],
            ]}
            />
          )}
        </Panel>
      )}

      <Panel title="Add an option to this product">
        <Field label="Name" required hint="For example Pack size.">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field
          label="Values"
          hint="One a line: the value, the price change and the weight change, separated by bars. End the price with % for a percentage."
        >
          <Textarea rows={4} value={form.values} onChange={(e) => setForm({ ...form, values: e.target.value })} />
        </Field>
        <div className="mb-3">
          <Checkbox
            label="A shopper must choose one"
            checked={form.isRequired}
            onChange={(e) => setForm({ ...form, isRequired: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={add} disabled={form.name === ''}>Add</Button>
      </Panel>
    </div>
  );
}

/* ============================================================ CAT-016 the media ========== */

const PICTURE_BYTES = 'ÿØÿà a picture';
const BROCHURE_BYTES = '%PDF-1.4 a brochure';
const MODEL_BYTES = 'glTF a model';

/** Pictures, a video, a turnable view, brochures and one 3D model. */
export function MediaTab({ productId }) {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [picture, setPicture] = useState({ fileName: '', widthPixels: '', heightPixels: '', altAttribute: '' });
  const [video, setVideo] = useState('');
  const [spin, setSpin] = useState([]);
  const [brochure, setBrochure] = useState({ title: '', fileName: '' });
  const [model, setModel] = useState({ fileName: '', altText: '', previewPictureId: '' });

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/media`)
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message }));
  }, [productId]);
  useEffect(load, [load]);

  const say = (res, good) => setNotice(res.ok === true
    ? { tone: 'success', text: good }
    : {
      tone: 'warning',
      text: res.refusedByUploadPolicy
        ? `${res.message} Nothing was stored.`
        : res.message ?? 'That did not work.',
    });

  const addPicture = async () => {
    const res = await api.post(`/catalogue/products/${productId}/media/pictures`, {
      fileName: picture.fileName,
      contentType: 'image/jpeg',
      fileContent: PICTURE_BYTES,
      widthPixels: picture.widthPixels === '' ? null : Number(picture.widthPixels),
      heightPixels: picture.heightPixels === '' ? null : Number(picture.heightPixels),
      altAttribute: picture.altAttribute || null,
    }).catch((err) => ({ ok: false, message: err.message }));
    say(res, res.resized
      ? `Added. It was larger than the shop allows, so it was made smaller (${res.picture.widthPixels} by ${res.picture.heightPixels}).`
      : 'Picture added.');
    setPicture({ fileName: '', widthPixels: '', heightPixels: '', altAttribute: '' });
    load();
  };

  const addVideo = async () => {
    const res = await api.post(`/catalogue/products/${productId}/media/videos`, { embedHtml: video })
      .catch((err) => ({ ok: false, message: err.message }));
    say(res, 'Video added.');
    setVideo('');
    load();
  };

  const saveSpin = async () => {
    const res = await api.post(`/catalogue/products/${productId}/media/360`, {
      pictureIds: spin.map(Number),
    }).catch((err) => ({ ok: false, message: err.message }));
    say(res, 'The turnable view is set. It appears below the main picture.');
    load();
  };

  const addBrochure = async () => {
    const res = await api.post(`/catalogue/products/${productId}/media/brochures`, {
      title: brochure.title,
      fileName: brochure.fileName,
      contentType: 'application/pdf',
      fileContent: BROCHURE_BYTES,
    }).catch((err) => ({ ok: false, message: err.message }));
    say(res, 'Brochure added. Shoppers get a download link with its title.');
    setBrochure({ title: '', fileName: '' });
    load();
  };

  const saveModel = async () => {
    const res = await api.post(`/catalogue/products/${productId}/media/3d`, {
      fileName: model.fileName,
      contentType: 'model/gltf-binary',
      fileContent: MODEL_BYTES,
      altText: model.altText || null,
      previewPictureId: model.previewPictureId === '' ? null : Number(model.previewPictureId),
    }).catch((err) => ({ ok: false, message: err.message }));
    say(res, res.replaced
      ? 'The model was replaced: a product carries one.'
      : 'Model added.');
    setModel({ fileName: '', altText: '', previewPictureId: '' });
    load();
  };

  if (!view) return <Spinner />;
  if (view.ok !== true) return <Alert tone="warning">{view.message}</Alert>;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Pictures" subtitle="Shown in this order, with a thumbnail each" bodyClass={view.pictures.length === 0 ? '' : 'p-0'}>
        {view.pictures.length === 0
          ? <p className="text-[13px] text-nop-muted">No picture yet.</p>
          : (
            <Grid
              columns={[
                { key: 'displayOrder', header: 'Order' },
                { key: 'filename', header: 'File' },
                {
                  key: 'size',
                  header: 'Size',
                  render: (p) => (p.widthPixels ? `${p.widthPixels} by ${p.heightPixels}` : 'not stated'),
                },
                { key: 'altAttribute', header: 'Alternative text' },
              ]}
              rows={view.pictures}
              rowKey={(p) => p.pictureId}
            />
          )}
        <p className="mt-3 text-[12.5px] text-nop-muted">
          {view.zoomSettingStated
            ? (view.zoomEnabled
              ? 'Opening a picture shows it full size over the page.'
              : 'Pictures do not open over the page in this shop.')
            : 'Whether a picture opens over the page is not set for this shop.'}
        </p>
      </Panel>

      <Panel title="Add a picture">
        <Field label="File name" required hint="A picture must really be a picture: the file itself is checked.">
          <Input value={picture.fileName} onChange={(e) => setPicture({ ...picture, fileName: e.target.value })} />
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Width in pixels">
            <Input type="number" value={picture.widthPixels} onChange={(e) => setPicture({ ...picture, widthPixels: e.target.value })} />
          </Field>
          <Field label="Height in pixels">
            <Input type="number" value={picture.heightPixels} onChange={(e) => setPicture({ ...picture, heightPixels: e.target.value })} />
          </Field>
        </div>
        <Field label="Alternative text">
          <Input value={picture.altAttribute} onChange={(e) => setPicture({ ...picture, altAttribute: e.target.value })} />
        </Field>
        <Button variant="brand" onClick={addPicture} disabled={picture.fileName === ''}>Add the picture</Button>
        <Citation className="mt-3">
          A picture larger than the shop's maximum is made smaller rather than refused. The file types and sizes
          allowed are the platform's upload policy, not the catalogue's.
        </Citation>
      </Panel>

      <Panel title="Video">
        {view.videos.length === 0
          ? <p className="text-[13px] text-nop-muted mb-3">No video yet.</p>
          : view.videos.map((v) => (
            <p key={v.videoId} className="text-[12.5px] font-mono break-all mb-2">
              {v.embed}
              <span className="font-sans text-nop-muted">
                {v.width && v.height ? ` - shown ${v.width} by ${v.height}` : ' - the frame size is not set for this shop'}
              </span>
            </p>
          ))}
        <Field label="Embed code">
          <Input value={video} onChange={(e) => setVideo(e.target.value)} placeholder="<iframe ...></iframe>" />
        </Field>
        <Button onClick={addVideo} disabled={video === ''}>Add the video</Button>
      </Panel>

      <Panel title="Turnable view" subtitle="Pictures that rotate in sequence below the main picture">
        {view.spin
          ? (
            <p className="text-[13px] mb-3">
              {view.spin.frames} pictures rotate in the viewer below the main picture.
            </p>
          )
          : <p className="text-[13px] text-nop-muted mb-3">No turnable view yet.</p>}
        <Field label="Which pictures" hint="At least two, in the order they turn.">
          <Select
            multiple
            value={spin}
            onChange={(e) => setSpin([...e.target.selectedOptions].map((o) => o.value))}
          >
            {view.pictures.map((p) => (
              <option key={p.pictureId} value={p.pictureId}>{p.filename}</option>
            ))}
          </Select>
        </Field>
        <Button onClick={saveSpin} disabled={spin.length < 2}>Save the turnable view</Button>
      </Panel>

      <Panel title="Brochures">
        {view.brochures.length === 0
          ? <p className="text-[13px] text-nop-muted mb-3">No brochure yet.</p>
          : (
            <ul className="text-[13px] mb-3 list-disc pl-5">
              {view.brochures.map((b) => <li key={b.downloadId}>{b.title}</li>)}
            </ul>
          )}
        <Field label="Title" required>
          <Input value={brochure.title} onChange={(e) => setBrochure({ ...brochure, title: e.target.value })} />
        </Field>
        <Field label="File name" required>
          <Input value={brochure.fileName} onChange={(e) => setBrochure({ ...brochure, fileName: e.target.value })} />
        </Field>
        <Button onClick={addBrochure} disabled={brochure.title === '' || brochure.fileName === ''}>Add the brochure</Button>
      </Panel>

      <Panel title="3D model" subtitle="One per product">
        {view.object3d
          ? (
            <KeyValue rows={[
              ['File', view.object3d.fileName],
              ['Alternative text', view.object3d.altText ?? '-'],
              ['Turns by itself', view.object3d.viewer.autoRotate === null ? 'not set for this shop' : (view.object3d.viewer.autoRotate ? 'yes' : 'no')],
              ['Shopper can turn it', view.object3d.viewer.cameraControl === null ? 'not set for this shop' : (view.object3d.viewer.cameraControl ? 'yes' : 'no')],
              ['Shopper can zoom', view.object3d.viewer.zoom === null ? 'not set for this shop' : (view.object3d.viewer.zoom ? 'yes' : 'no')],
              ['Loads only when seen', view.object3d.viewer.lazyLoading === null ? 'not set for this shop' : (view.object3d.viewer.lazyLoading ? 'yes' : 'no')],
            ]}
            />
          )
          : <p className="text-[13px] text-nop-muted mb-3">No model yet.</p>}
        <Field label="File name" required hint="Only a .glb file is accepted.">
          <Input value={model.fileName} onChange={(e) => setModel({ ...model, fileName: e.target.value })} />
        </Field>
        <Field label="Alternative text">
          <Input value={model.altText} onChange={(e) => setModel({ ...model, altText: e.target.value })} />
        </Field>
        <Field label="Preview picture">
          <Select value={model.previewPictureId} onChange={(e) => setModel({ ...model, previewPictureId: e.target.value })}>
            <option value="">none</option>
            {view.pictures.map((p) => <option key={p.pictureId} value={p.pictureId}>{p.filename}</option>)}
          </Select>
        </Field>
        <Button onClick={saveModel} disabled={model.fileName === ''}>Save the model</Button>
        <Citation className="mt-3">
          A seller may add a model only to its own product, and only where the shop allows sellers to add them.
        </Citation>
      </Panel>
    </div>
  );
}

/* ============================================================ CAT-017 the languages ====== */

/** One tab per published language, with machine help for the empty fields. */
export function LanguagesTab({ productId }) {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [active, setActive] = useState(null);
  const [form, setForm] = useState({});
  const [suggestion, setSuggestion] = useState(null);

  const load = useCallback(() => {
    api.get(`/catalogue/products/${productId}/localized`)
      .then((d) => {
        setView(d);
        const first = d.languages?.[0];
        if (first) {
          setActive((current) => current ?? first.languageId);
          setForm((current) => (Object.keys(current).length === 0 ? first.fields : current));
        }
      })
      .catch((err) => setView({ ok: false, message: err.message }));
  }, [productId]);
  useEffect(load, [load]);

  const choose = (languageId) => {
    setActive(Number(languageId));
    const language = view.languages.find((l) => Number(l.languageId) === Number(languageId));
    setForm(language?.fields ?? {});
  };

  const save = async () => {
    const res = await api.post(`/catalogue/products/${productId}/localized`, {
      languageId: active, values: form,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved. Shoppers in that language see these words; an empty field falls back to the shop language.' }
      : { tone: 'warning', text: res.message ?? 'Nothing was saved.' });
    load();
  };

  const preTranslate = async () => {
    const res = await api.post(`/catalogue/products/${productId}/pre-translate`, { languageId: active })
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({
        tone: 'warning',
        text: res.keyRequired
          ? 'A translation service key is needed before anything can be pre-translated.'
          : res.message ?? 'Nothing was translated.',
      });
      return;
    }
    setNotice({
      tone: 'success',
      text: `Filled ${res.filled.length} empty fields by machine. The listing is marked for someone to check before it goes on sale.`,
    });
    load();
  };

  const generate = async () => {
    const res = await api.post(`/catalogue/products/${productId}/generate-description`, {})
      .catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'No text was offered.' });
      return;
    }
    setSuggestion(res);
  };

  if (!view) return <Spinner />;
  if (view.ok !== true) return <Alert tone="warning">{view.message}</Alert>;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <div className="flex flex-wrap gap-2">
        {view.languages.map((l) => (
          <Button
            key={l.languageId}
            size="sm"
            variant={Number(active) === Number(l.languageId) ? 'primary' : 'default'}
            onClick={() => choose(l.languageId)}
          >
            {l.name}
          </Button>
        ))}
      </div>

      <Panel title={`In ${view.languages.find((l) => Number(l.languageId) === Number(active))?.name ?? 'this language'}`}>
        {(view.fields ?? []).map((field) => (
          <Field
            key={field}
            label={{
              name: 'Product name',
              shortDescription: 'Short description',
              fullDescription: 'Full description',
              metaTitle: 'Page title',
              metaDescription: 'Page description',
              metaKeywords: 'Page keywords',
              seName: 'Web address',
            }[field] ?? field}
          >
            {field === 'fullDescription'
              ? (
                <Textarea
                  rows={4}
                  value={form[field] ?? ''}
                  onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                />
              )
              : (
                <Input
                  value={form[field] ?? ''}
                  onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                />
              )}
          </Field>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button variant="brand" onClick={save}>Save this language</Button>
          <Button onClick={preTranslate}>Fill the empty fields by machine</Button>
          <Button onClick={generate}>Offer a description</Button>
        </div>
        <Citation className="mt-3">
          A field left empty is not a gap: the shopper sees the shop language instead. Machine-filled words are marked
          for someone to check before the listing goes on sale.
        </Citation>
      </Panel>

      {suggestion && (
        <Panel title="Suggested description" subtitle="Nothing is saved until you save the product">
          {suggestion.suggestion
            ? (
              <>
                <Textarea rows={4} value={suggestion.suggestion} readOnly />
                <p className="text-[12.5px] text-nop-muted mt-2">
                  Copy what you want into the full description and save.
                </p>
              </>
            )
            : <Alert tone="info">{suggestion.note}</Alert>}
        </Panel>
      )}
    </div>
  );
}

/* ============================================================ CAT-005 the quality check == */

/** What this listing still needs, and what is only worth a word of warning. */
export function QualityTab({ productId }) {
  const [view, setView] = useState(null);

  useEffect(() => {
    api.get(`/catalogue/products/${productId}/quality-check`)
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message }));
  }, [productId]);

  if (!view) return <Spinner />;

  return (
    <div className="space-y-4">
      {view.maySubmit
        ? <Alert tone="success" title="This listing can be submitted">Nothing is missing.</Alert>
        : (
          <Alert tone="warning" title="This listing cannot be submitted yet">
            {view.message}
            <ul className="list-disc pl-5 mt-2">
              {(view.missing ?? []).map((m) => <li key={m}>{m}</li>)}
            </ul>
          </Alert>
        )}

      {(view.warnings ?? []).length > 0 && (
        <Panel title="Worth a look" subtitle="These do not stop a submission">
          <ul className="text-[13px] list-disc pl-5">
            {view.warnings.map((w, i) => <li key={`${w.messageKey}-${i}`}>{w.message}</li>)}
          </ul>
        </Panel>
      )}

      {view.minimumImagePixels === null && (
        <Alert tone="info">
          The smallest picture the shop recommends is a client value with no default, so no picture is called small
          until it is set.
        </Alert>
      )}
    </div>
  );
}

/* ============================================================ CAT-032 the audit tab ====== */

/** Who looked at this listing and who changed what, with the old and the new value. */
export function AuditTab({ productId }) {
  const [view, setView] = useState(null);

  useEffect(() => {
    api.get(`/catalogue/products/${productId}/audit`)
      .then(setView)
      .catch((err) => setView({ ok: false, message: err.message, denied: err.status === 403 }));
  }, [productId]);

  if (!view) return <Spinner />;
  if (view.ok !== true) {
    return (
      <Alert tone="warning" title="Access denied">
        This record is only for the people allowed to read it.
      </Alert>
    );
  }

  const valueOf = (v) => {
    if (v === null || v === undefined) return '-';
    if (typeof v === 'object') {
      return Object.entries(v).map(([k, value]) => `${k}: ${value === null ? '-' : String(value)}`).join(', ');
    }
    return String(v);
  };

  return (
    <Panel title="Everything that happened to this listing" bodyClass="p-0">
      <Grid
        columns={[
          { key: 'at', header: 'When', render: (e) => new Date(e.at).toLocaleString() },
          { key: 'actor', header: 'Who' },
          { key: 'ipAddress', header: 'From', render: (e) => e.ipAddress ?? '-' },
          { key: 'fields', header: 'What', render: (e) => (e.after ? Object.keys(e.after).join(', ') : '-') },
          { key: 'before', header: 'Was', render: (e) => valueOf(e.before) },
          { key: 'after', header: 'Became', render: (e) => valueOf(e.after) },
        ]}
        rows={view.entries}
        rowKey={(e, i) => `${e.at}-${i}`}
        empty="Nothing has happened to this listing yet."
      />
    </Panel>
  );
}

/* ============================================================ CAT-005 the schemas ======== */

/** What each category asks of a listing, and the second person who agrees to a change. */
export function AdminCategorySchemas() {
  const [view, setView] = useState(null);
  const [gaps, setGaps] = useState(null);
  const [attributes, setAttributes] = useState([]);
  const [categories, setCategories] = useState([]);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({
    categoryId: '', requiredFields: [], requiredSpecificationAttributeIds: [], inheritToSubcategories: true,
  });

  const load = useCallback(() => {
    api.get('/catalogue/schemas').then(setView).catch((err) => setView({ ok: false, message: err.message }));
    api.get('/catalogue/schema-gaps').then(setGaps).catch(() => setGaps(null));
    api.get('/catalogue/specification-attributes').then(setAttributes).catch(() => setAttributes([]));
    api.get('/catalogue/taxonomy/admin').then((d) => setCategories(Array.isArray(d) ? d : [])).catch(() => setCategories([]));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    const res = await api.post('/catalogue/schemas', {
      categoryId: Number(form.categoryId),
      requiredFields: form.requiredFields,
      requiredSpecificationAttributeIds: form.requiredSpecificationAttributeIds.map(Number),
      inheritToSubcategories: form.inheritToSubcategories,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true) {
      setNotice({ tone: 'warning', text: res.message ?? 'Nothing was saved.' });
      return;
    }
    setNotice({ tone: 'info', text: `${res.message} Someone else has to agree to it before listings are held to it.` });
    setForm({
      categoryId: '', requiredFields: [], requiredSpecificationAttributeIds: [], inheritToSubcategories: true,
    });
    load();
  };

  const decide = async (versionId, decision) => {
    const res = await api.post(`/catalogue/schemas/versions/${versionId}/decide`, { decision })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: decision === 'approve'
          ? `Agreed. ${res.appliesTo}`
          : 'Turned down. The required set is unchanged.',
      }
      : { tone: 'warning', text: res.message ?? 'The decision was not recorded.' });
    load();
  };

  if (!view) {
    return (
      <AdminPage title="Category requirements" breadcrumb={<Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, { label: 'Category requirements' }]} />}>
        <Spinner />
      </AdminPage>
    );
  }

  const FIELDS = [
    ['gtin', 'GTIN'],
    ['shortDescription', 'Short description'],
    ['metaTitle', 'Page title'],
    ['weightKg', 'Weight'],
    ['length', 'Length'],
    ['width', 'Width'],
    ['height', 'Height'],
  ];

  return (
    <AdminPage
      title="Category requirements"
      breadcrumb={<Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Catalog' }, { label: 'Category requirements' }]} />}
      intro="What a listing in a category must carry. A change waits for a second person before any listing is held to it."
    >
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <Panel title="Waiting for someone to agree" bodyClass={(view.pending ?? []).length === 0 ? '' : 'p-0'}>
        {(view.pending ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nothing is waiting.</p>
          : (
            <Grid
              columns={[
                { key: 'categoryName', header: 'Category' },
                { key: 'requiredFields', header: 'Fields', render: (v) => (v.requiredFields ?? []).join(', ') || '-' },
                {
                  key: 'requiredSpecificationAttributeNames',
                  header: 'Attributes',
                  render: (v) => (v.requiredSpecificationAttributeNames ?? []).join(', ') || '-',
                },
                { key: 'createdBy', header: 'Proposed by' },
                {
                  key: 'decide',
                  header: '',
                  align: 'right',
                  render: (v) => (
                    <span className="flex gap-2 justify-end">
                      <Button size="sm" variant="primary" onClick={() => decide(v.id, 'approve')}>Agree</Button>
                      <Button size="sm" onClick={() => decide(v.id, 'reject')}>Turn down</Button>
                    </span>
                  ),
                },
              ]}
              rows={view.pending}
              rowKey={(v) => v.id}
            />
          )}
        <Citation className="mt-3">
          The person who proposed a change cannot be the one who agrees to it. Once agreed, it applies to listings
          submitted from then on; listings already on sale stay on sale and appear below.
        </Citation>
      </Panel>

      <Panel title="In force now" bodyClass={(view.schemas ?? []).length === 0 ? '' : 'p-0'}>
        {(view.schemas ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No category asks for anything in particular yet.</p>
          : (
            <Grid
              columns={[
                { key: 'categoryName', header: 'Category' },
                { key: 'requiredFields', header: 'Fields', render: (s) => (s.requiredFields ?? []).join(', ') || '-' },
                {
                  key: 'requiredSpecificationAttributeNames',
                  header: 'Attributes',
                  render: (s) => (s.requiredSpecificationAttributeNames ?? []).join(', ') || '-',
                },
                {
                  key: 'inheritToSubcategories',
                  header: 'Applies below',
                  render: (s) => (s.inheritToSubcategories === false ? 'no' : <Badge tone="green">yes</Badge>),
                },
                { key: 'approvedBy', header: 'Agreed by', render: (s) => s.approvedBy ?? '-' },
              ]}
              rows={view.schemas}
              rowKey={(s) => s.id}
            />
          )}
      </Panel>

      <Panel title="Change what a category asks for">
        <Field label="Which category" required>
          <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
            <option value="">choose one</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Fields a listing must carry">
          <Select
            multiple
            value={form.requiredFields}
            onChange={(e) => setForm({ ...form, requiredFields: [...e.target.selectedOptions].map((o) => o.value) })}
          >
            {FIELDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
        <Field label="Attributes a listing must carry">
          <Select
            multiple
            value={form.requiredSpecificationAttributeIds}
            onChange={(e) => setForm({
              ...form, requiredSpecificationAttributeIds: [...e.target.selectedOptions].map((o) => o.value),
            })}
          >
            {attributes.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <div className="mb-3">
          <Checkbox
            label="Apply it to the categories below this one"
            checked={form.inheritToSubcategories}
            onChange={(e) => setForm({ ...form, inheritToSubcategories: e.target.checked })}
          />
        </div>
        <Button variant="brand" onClick={save} disabled={form.categoryId === ''}>Propose the change</Button>
      </Panel>

      <Panel title="Listings that do not meet what their category now asks" bodyClass={(gaps?.gaps ?? []).length === 0 ? '' : 'p-0'}>
        {(gaps?.gaps ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Every listing meets what its categories ask for.</p>
          : (
            <>
              <Grid
                columns={[
                  { key: 'productName', header: 'Listing' },
                  { key: 'vendorName', header: 'Seller', render: (g) => g.vendorName ?? 'the shop' },
                  { key: 'missing', header: 'What it is missing', render: (g) => (g.missing ?? []).join(', ') },
                  {
                    key: 'stillPublished',
                    header: 'On sale',
                    render: (g) => (g.stillPublished ? <Badge tone="green">yes</Badge> : 'no'),
                  },
                ]}
                rows={gaps.gaps}
                rowKey={(g) => g.productId}
              />
              <p className="px-3 py-2 text-[12.5px] text-nop-muted">{gaps.note}</p>
            </>
          )}
      </Panel>
    </AdminPage>
  );
}
