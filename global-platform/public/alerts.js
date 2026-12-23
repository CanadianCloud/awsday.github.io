(() => {
  const names = { sponsor: 'Sponsor', speaker: 'Speaker', volunteer: 'Volunteer' };
  const details = {
    sponsor: ['Sponsorship interests (optional)', 'What would your organization like to support?'],
    speaker: ['Talk abstract', 'What will people learn from your talk?'],
    volunteer: ['Skills and availability (optional)', 'How would you like to help?'],
  };
  const consentText = 'I agree to share this application with matching organizers so they can invite me by email.';
  const alertsText = 'Email me when a city joins, an event date is announced, applications open or an event is three months away.';
  const defaultPlace = role => ({ type: { sponsor: 'any', speaker: 'region', volunteer: 'city' }[role] });
  let catalog;

  async function api(path, body) {
    const res = await fetch('/api/' + path, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : { cache: 'no-store' });
    const payload = await res.json();
    if (!res.ok || !payload.data) throw Object.assign(new Error(payload.error || 'Try again shortly.'), { status: res.status });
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

  const dashboard = () => el('a', { className: 'alert-link', href: '/organize/?profile=1' }, 'My applications');

  function field(label, control) {
    return el('label', { className: 'application-field' }, label, control);
  }

  function placeLabel(place) {
    const country = id => catalog.countries.find(item => item.id === id)?.name || id;
    if (place.type === 'any') return 'Worldwide';
    if (place.type === 'country') return country(place.id);
    if (place.type === 'region') return catalog.regions.find(item => item.id === place.id)?.name || place.id;
    return place.country ? place.name + ', ' + country(place.country) : place.name;
  }

  async function start(route, key) {
    const dialog = el('dialog', { className: 'alert-dialog' });
    dialog.setAttribute('aria-labelledby', 'alert-title');
    const close = button('×', () => dialog.close());
    close.ariaLabel = 'Close';
    close.className = 'alert-close';
    const title = el('h2', { id: 'alert-title', tabIndex: -1 }, 'Loading…');
    const form = el('form', { className: 'alert-form' });
    const error = el('p', { role: 'alert', className: 'alert-error' });
    const list = el('datalist', { id: 'alert-city-names' });
    for (const name of document.querySelectorAll('#city-directory h3')) list.append(new Option(name.textContent));
    const topic = route === 'unsubscribe' ? 'Email alerts' : 'General application';
    dialog.append(close, el('p', { className: 'alert-kicker' }, 'AWS Day · ' + topic), title, form, list);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();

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
        const controls = [...form.querySelectorAll('button,input,select,textarea')];
        controls.forEach(control => { control.disabled = true; });
        primary.textContent = 'Please wait…';
        try {
          await action();
        } catch (ex) {
          error.textContent = ex.status ? ex.message : 'We couldn’t connect to AWS Day. Try again in a moment.';
          if ([401, 409, 410].includes(ex.status)) error.append(' ', dashboard());
          error.scrollIntoView({ block: 'nearest' });
        } finally {
          controls.forEach(control => { control.disabled = false; });
          primary.textContent = submit;
        }
      };
    }

    function done(heading, message) {
      screen(heading, [el('p', {}, message)], 'Done', () => dialog.close(), [dashboard()]);
    }

    function saved(role) {
      done(names[role] + ' application saved', 'Matching organizers can invite you to their events. Accept an invitation to send your application to that committee for review.');
    }

    function application(role, { email, application: existing }) {
      const places = existing?.locations || [defaultPlace(role)];
      const name = el('input', { name: 'name', autoComplete: 'name', required: true, maxLength: 160, value: existing?.name || '' });
      const address = el('input', { type: 'email', name: 'email', autoComplete: 'email', required: true, maxLength: 254,
        value: email, readOnly: !!email });
      const heading = el('input', { name: 'title', required: true, maxLength: 180, value: existing?.title || '' });
      const track = el('input', { name: 'track', maxLength: 80, value: existing?.track || '' });
      const description = el('textarea', { name: 'details', rows: 3, maxLength: 3500, required: role === 'speaker',
        placeholder: details[role][1], value: existing?.details || '' });
      const consent = el('input', { type: 'checkbox', name: 'consent', required: true, checked: !!existing });
      const alerts = el('input', { type: 'checkbox', name: 'alertsEnabled', checked: existing?.alertsEnabled ?? true });
      const pair = (...children) => el('div', { className: 'application-pair' }, ...children);
      const fields = [
        note('Use the same email for each role to see all your applications in one dashboard.'),
        pair(field('Full name', name), field('Email address', address)),
      ];
      if (role === 'sponsor') {
        heading.autocomplete = 'organization';
        fields.push(field('Organization', heading));
      }
      if (role === 'speaker') fields.push(pair(field('Talk title', heading), field('Track (optional)', track)));
      fields.push(field(details[role][0], description), locations(role, places),
        el('label', { className: 'application-check' }, consent, consentText),
        el('label', { className: 'application-check' }, alerts, alertsText));
      const privacy = note('Accepting an invitation submits your application for event review. ');
      privacy.append(el('a', { href: '/privacy/#alerts', target: '_blank', rel: 'noopener' }, 'Privacy'));
      fields.push(privacy);
      const version = existing?.version ?? null;
      function withdraw() {
        screen('Withdraw your ' + role + ' application?', [
          el('p', {}, 'Organizers will no longer find this general application. Your other roles and applications already sent to events stay unchanged.'),
        ], 'Confirm withdrawal', async () => {
          await api('general', { action: 'withdraw', role, version });
          done('Application withdrawn', 'Your general ' + role + ' application has been removed.');
        }, [button('Keep my application', edit)]);
      }
      function edit() {
        screen(existing ? 'Edit ' + role + ' application' : 'Apply as a ' + role, fields,
          existing ? 'Save changes' : email ? 'Submit application' : 'Send confirmation link', async () => {
            const result = await api('general', {
              action: 'save', role, name: name.value, email: address.value.trim(), title: heading.value,
              track: track.value, details: description.value, locations: places, consent: consent.checked,
              alertsEnabled: alerts.checked, version,
            });
            if (result.verificationRequired) {
              done('Check your inbox', 'Open the link sent to ' + address.value.trim() + ' to review and confirm your ' + role + ' application.');
            } else if (result.saved) saved(role);
          }, existing ? [button('Withdraw application', withdraw)] : []);
      }
      edit();
    }

    function review(data) {
      const summary = el('dl', { className: 'application-summary' });
      function row(label, value) {
        if (value) summary.append(el('dt', {}, label), el('dd', {}, value));
      }
      row('Full name', data.name);
      row('Email address', data.email);
      row(data.role === 'speaker' ? 'Talk title' : 'Organization', data.title);
      row('Track', data.track);
      row(details[data.role][0].replace(' (optional)', ''), data.details);
      row('Locations', data.locations.map(placeLabel).join(' · '));
      row('Event alerts', data.alertsEnabled ? 'On' : 'Off');
      screen('Confirm your ' + data.role + ' application', [
        summary, note('By confirming, you agree to share this application with matching organizers and receive invitations by email. You decide which invitations to accept.'),
      ], 'Confirm application', async () => {
        await api('general', { action: 'confirm', token: key });
        saved(data.role);
      }, [button('Cancel', () => dialog.close())]);
    }

    if (route === 'unsubscribe') {
      screen('Stop opportunity alerts?', [
        el('p', {}, 'This stops event alerts for all roles. To stop invitations from organizers, withdraw the relevant general application in My applications.'),
      ], 'Unsubscribe', async () => {
        await api('alerts', { action: 'unsubscribe', key });
        done('Unsubscribed', 'Your event alerts are off. Your applications and invitations are unchanged.');
      }, [button('Keep my alerts', () => dialog.close())]);
      return;
    }

    try {
      const [places, data] = await Promise.all([
        catalog || api('alerts'),
        route === 'confirm' ? api('general', { action: 'preview', token: key }) : api('general?role=' + route),
      ]);
      if (!dialog.open) return;
      catalog = places;
      if (route === 'confirm') review(data);
      else application(route, data);
    } catch (ex) {
      if (!dialog.open) return;
      const retry = !ex.status || ex.status >= 500;
      screen('Application unavailable', [note(ex.status ? ex.message : 'We couldn’t load your application. Please try again.')],
        retry ? 'Try again' : 'Close', () => {
          dialog.close();
          if (retry) start(route, key);
        }, [dashboard()]);
    }
  }

  function openFromHash() {
    if (location.hash === '#alerts/manage') return location.replace('/organize/?profile=1');
    const match = /^#(?:apply\/(sponsor|speaker|volunteer)|(confirm|alerts\/unsubscribe)\/([\w-]{43}))$/.exec(location.hash);
    if (!match) return;
    // Keep private links out of server logs, referrers and copied URLs.
    history.replaceState(null, '', location.pathname + location.search);
    document.querySelector('.alert-dialog[open]')?.close();
    start(match[1] || (match[2] === 'confirm' ? 'confirm' : 'unsubscribe'), match[3]);
  }
  window.addEventListener('hashchange', openFromHash);
  openFromHash();
})();
