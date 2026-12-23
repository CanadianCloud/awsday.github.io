(() => {
  const names = { sponsor: 'Sponsor', speaker: 'Speaker', volunteer: 'Volunteer' };
  const triggers = { city: 'A new city joins AWS Day', open: 'Applications open for my roles', reminder: 'An event is three months away' };
  const defaultPlace = role => ({ type: { sponsor: 'any', speaker: 'region', volunteer: 'city' }[role] });
  let catalog;

  async function api(body) {
    const res = await fetch('/api/alerts', body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    const payload = await res.json();
    if (!res.ok) throw Object.assign(new Error(payload.error || 'Try again shortly.'), { status: res.status });
    return payload.data;
  }

  function el(tag, attrs, ...content) {
    const node = Object.assign(document.createElement(tag), attrs);
    node.append(...content);
    return node;
  }
  const note = text => el('p', { className: 'alert-note' }, text);
  const button = (label, onclick) => el('button', { type: 'button', className: 'alert-link', onclick }, label);
  function select(label, entries, selected, onchange) {
    const field = el('select', { ariaLabel: label, required: true, onchange });
    for (const { id, name } of entries) field.add(new Option(name, id, false, id === selected));
    return field;
  }

  function locations(role, places) {
    const box = el('fieldset', { className: 'alert-places' }, el('legend', {}, names[role] + ' locations'));
    function draw(focus) {
      box.replaceChildren(box.firstChild);
      const any = places[0]?.type === 'any';
      const choices = [
        { id: 'any', name: 'Worldwide' }, { id: 'region', name: 'Region' },
        { id: 'country', name: 'Country' }, { id: 'city', name: 'City' },
      ];
      places.forEach((place, i) => {
        const label = names[role] + ' location ' + (i + 1);
        const kind = select(label + ' type', places.length > 1 ? choices.slice(1) : choices, place.type, () => {
          places[i] = { type: kind.value };
          draw(i);
        });
        const row = el('div', { className: 'alert-place' }, kind);
        if (place.type === 'city') {
          const city = el('input', {
            ariaLabel: label + ' city', placeholder: 'City name', required: true, maxLength: 100, value: place.name || '',
            oninput() { place.name = city.value; city.setCustomValidity(''); },
            onchange() { if (!/\p{L}/u.test(city.value) || /[<>]/.test(city.value)) city.setCustomValidity('Enter a valid city name.'); },
          });
          city.setAttribute('list', 'alert-city-names');
          const country = select(label + ' country', [{ id: '', name: 'Any country' }, ...catalog.countries],
            place.country, () => { place.country = country.value; });
          country.required = false;
          row.append(el('div', { className: 'alert-city' }, city, country));
        } else if (place.type !== 'any') {
          const options = place.type === 'region' ? catalog.regions : catalog.countries;
          const field = select(label + ' ' + place.type, [{ id: '', name: 'Choose a ' + place.type }, ...options],
            place.id, () => { place.id = field.value; });
          row.append(field);
        }
        if (places.length > 1) {
          const remove = button('×', () => { places.splice(i, 1); draw(Math.max(i - 1, 0)); });
          remove.ariaLabel = 'Remove ' + label;
          row.append(remove);
        }
        box.append(row);
        if (focus === i) kind.focus();
      });
      if (any) box.append(note('Includes every current and future AWS Day city.'));
      if (places.some(p => p.type === 'city')) box.append(note('You can enter a city even if it hasn’t joined yet.'));
      if (!any && places.length < 20) box.append(button('+ Add another place', () => {
        places.push({ type: places.at(-1).type });
        draw(places.length - 1);
      }));
    }
    draw();
    return box;
  }

  async function start(route, key) {
    const dialog = el('dialog', { className: 'alert-dialog' });
    dialog.setAttribute('aria-labelledby', 'alert-title');
    const close = button('×', () => dialog.close());
    close.ariaLabel = 'Close';
    close.className = 'alert-close';
    const title = el('h2', { id: 'alert-title', tabIndex: -1 });
    const form = el('form', { className: 'alert-form' });
    const error = el('p', { role: 'alert', className: 'alert-error' });
    const list = el('datalist', { id: 'alert-city-names' });
    for (const name of document.querySelectorAll('#city-directory h3')) list.append(new Option(name.textContent));
    dialog.append(close, el('p', { className: 'alert-kicker' }, 'AWS Day · Email alerts'), title, form, list);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();

    let email = '', token, existing = false, manage = route === 'manage';
    let prefs = { roles: route === 'manage' ? {} : { [route]: [defaultPlace(route)] }, triggers: Object.keys(triggers) };
    function screen(heading, fields, submit, action, extra = []) {
      title.textContent = heading;
      error.replaceChildren();
      const primary = el('button', { type: 'submit', className: 'button button-primary' }, submit);
      form.replaceChildren(...fields, error, primary, ...extra);
      dialog.scrollTop = 0;
      title.focus({ preventScroll: true });
      form.onsubmit = async event => {
        event.preventDefault();
        if (primary.disabled) return;
        error.replaceChildren();
        const controls = [...form.querySelectorAll('button,input,select')];
        controls.forEach(control => { control.disabled = true; });
        primary.textContent = 'Please wait…';
        try {
          await action();
        } catch (ex) {
          error.textContent = ex.status ? ex.message : 'We couldn’t connect to AWS Day. Try again in a moment.';
          if (token && [401, 409].includes(ex.status)) {
            error.append(' ', button('Verify again', () => { token = null; manage = true; address(); }));
          }
          error.scrollIntoView({ block: 'nearest' });
        } finally {
          controls.forEach(control => { control.disabled = false; });
          primary.textContent = submit;
        }
      };
    }

    function done(removed) {
      screen(removed ? 'Unsubscribed' : 'Your alerts are on', [
        el('p', {}, removed ? 'You won’t receive further opportunity alerts from this subscription. Your event applications are unchanged.'
          : 'We’ll email ' + email + ' when there’s a match. Use the link in any alert to change your choices or unsubscribe.'),
      ], 'Done', () => dialog.close());
    }

    function unsubscribe() {
      screen('Stop all opportunity alerts?', [el('p', {}, 'This stops sponsor, speaker and volunteer alerts. Your event applications and portal emails will stay active.')],
        'Unsubscribe', async () => {
          await api(key ? { action: 'unsubscribe', key } : { action: 'remove', token });
          done(true);
        }, [button('Keep my alerts', () => key ? dialog.close() : settings())]);
    }

    async function save() {
      await api({ action: 'save', token, preferences: prefs, consent: true });
      done(false);
    }
    function emailField() {
      const field = el('input', { type: 'email', name: 'email', autoComplete: 'email', placeholder: 'you@example.com',
        value: email, required: true, maxLength: 254, oninput() { email = field.value.trim(); } });
      return el('label', { className: 'alert-email' }, 'Email address', field);
    }
    async function requestCode() {
      email = form.elements.email.value.trim();
      await api({ action: 'request', email });
      if (!dialog.open) return;
      const code = el('input', { type: 'text', inputMode: 'numeric', autoComplete: 'one-time-code',
        pattern: '[0-9]{8}', maxLength: 8, required: true, placeholder: '8-digit code' });
      const fields = [el('p', {}, 'Enter the code we sent to ' + email + '. It expires in 12 minutes.'),
        el('label', { className: 'alert-email' }, 'Verification code', code)];
      if (!manage) fields.push(note('By confirming, you agree to receive the opportunity emails you selected. Unsubscribe anytime.'));
      screen('Check your inbox', fields, manage ? 'Verify email' : 'Verify and subscribe', async () => {
        const result = await api({ action: 'verify', email, code: code.value });
        if (!dialog.open) return;
        token = result.token;
        existing = !!result.preferences;
        if (existing) {
          // Show all saved interests and the requested additions for review.
          // Never silently replace an existing subscriber’s choices.
          prefs = manage ? result.preferences : {
            roles: { ...result.preferences.roles, ...prefs.roles },
            triggers: result.preferences.triggers,
          };
        }
        if (manage || existing) return settings();
        try {
          await save();
        } catch (error) {
          settings();
          throw error;
        }
      }, [button('Change email or request another code', () => manage ? address() : settings())]);
      code.focus();
    }

    function address() {
      screen('Manage alerts', [el('p', {}, 'Verify your email to see your choices, change locations or unsubscribe.'), emailField()],
        'Email me a code', requestCode);
    }
    function settings() {
      const selected = prefs.roles;
      const roleInputs = el('fieldset', { className: 'alert-roles' }, el('legend', {}, 'Choose one or more roles'));
      const places = el('div', { className: 'alert-locations' });
      const fields = [roleInputs, places];
      const previous = {};
      for (const [role, name] of Object.entries(names)) {
        const group = el('div', {});
        function show() { group.replaceChildren(...(selected[role] ? [locations(role, selected[role])] : [])); }
        show();
        places.append(group);
        const check = el('input', { type: 'checkbox', checked: !!selected[role], onchange() {
          if (check.checked) selected[role] = previous[role] || [defaultPlace(role)];
          else { previous[role] = selected[role]; delete selected[role]; }
          show();
        } });
        roleInputs.append(el('label', {}, check, name));
      }
      const when = el('fieldset', { className: 'alert-when' }, el('legend', {}, 'Email me when'));
      for (const [id, label] of Object.entries(triggers)) {
        const input = el('input', { type: 'checkbox', checked: prefs.triggers.includes(id), onchange() {
          prefs.triggers = input.checked ? [...prefs.triggers, id] : prefs.triggers.filter(v => v !== id);
        } });
        when.append(el('label', {}, input, label));
      }
      fields.push(when);
      if (token) {
        fields.unshift(note(existing ? 'Review all alerts for ' + email + ' before saving.' : 'Choose the alerts you’d like at ' + email + '.'));
        fields.push(note('By saving, you agree to receive these emails. You can unsubscribe at any time.'));
      } else {
        fields.push(emailField());
        const privacy = note('We’ll send a verification code. No account needed. ');
        privacy.append(el('a', { href: '/privacy/#alerts', target: '_blank', rel: 'noopener' }, 'Privacy'));
        fields.push(privacy);
      }
      screen(token ? 'Your opportunity alerts' : 'Get opportunity alerts', fields, token ? 'Save my alerts' : 'Email me a code', async () => {
        if (!Object.keys(selected).length) { error.textContent = 'Select at least one role.'; return; }
        if (!prefs.triggers.length) { error.textContent = 'Select at least one email notification.'; return; }
        if (token) await save();
        else await requestCode();
      }, existing ? [button('Unsubscribe from all alerts', unsubscribe)] : []);
    }

    if (key) return unsubscribe();
    title.textContent = 'Loading alerts…';
    try {
      catalog ??= await api();
      if (dialog.open) route === 'manage' ? address() : settings();
    } catch {
      screen('Alerts are unavailable', [note('We couldn’t load the location list.')], 'Try again', () => {
        dialog.close();
        start(route);
      });
    }
  }

  function openFromHash() {
    const match = /^#alerts\/(?:(sponsor|speaker|volunteer|manage)|unsubscribe\/([\w-]{43}))$/.exec(location.hash);
    if (!match) return;
    // Fragment links keep unsubscribe secrets out of server logs and referrers.
    history.replaceState(null, '', location.pathname + location.search);
    start(match[1], match[2]);
  }
  window.addEventListener('hashchange', openFromHash);
  openFromHash();
})();
