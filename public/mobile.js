(() => {
  'use strict';
  const root = document.querySelector('#app');
  const phoneField = '<div class="field"><label for="mobilePhone">Mobile number</label><input id="mobilePhone" type="tel" inputmode="tel" placeholder="+91  10-digit number" autocomplete="tel" required maxlength="18"></div>';
  const submit = label => '<button class="btn btn-primary" type="submit">' + label + '</button>';
  const base = '/api/auth/mobile';
  const errorBox = '<div class="phone-error" role="alert"></div>';
  const business = {'green-gallery':'Green Gallery', alliance:'Alliance'};

  async function request(path, body, method = 'POST', apiFetch) {
    const options = {method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)};
    const result = apiFetch ? await apiFetch(path, options, 25000) :
      await fetch(path, {...options, credentials:'same-origin', signal:AbortSignal.timeout(25000)});
    const data = await result.json().catch(() => null);
    if (!result.ok || !data) throw Error(data?.error || 'Could not complete the request. Please retry.');
    return data;
  }

  function bindForm(form, fn) {
    form.onsubmit = async e => {
      e.preventDefault();
      if (form.dataset.busy) return;
      form.dataset.busy = 'yes';
      const error = form.querySelector('.phone-error');
      error.textContent = '';
      const controls = form.querySelectorAll('button');
      controls.forEach(b => b.disabled = true);
      try {
        await fn();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        delete form.dataset.busy;
        controls.forEach(b => b.disabled = false);
      }
    };
  }

  function login(first = null) {
    root.innerHTML = `<main class="phone-stage"><section class="phone-card">
      <div class="phone-logo"><img src="/icon.svg" width="44" height="44" alt="">QuoteDesk</div>
      <h1>${first ? 'Set your password' : 'Sign in'}</h1>
      <p class="phone-description">${first ? 'Choose a private password with 15 or more characters to finish signing in.' : 'Use your approved mobile number and QuoteDesk password.'}</p>
      <form class="phone-form" method="post">
        ${first ? '<input id="mobilePhone" autocomplete="username" type="hidden">' : phoneField.replace('autocomplete="tel"', 'autocomplete="username"')}
        <div class="field"><label for="mobilePassword">${first ? 'New password' : 'Password'}</label>
          <input id="mobilePassword" type="password" autocomplete="${first ? 'new-password' : 'current-password'}" maxlength="128" ${first ? 'minlength="15"' : ''} required></div>
        ${first ? '<div class="field"><label for="repeatPassword">Confirm new password</label><input id="repeatPassword" type="password" autocomplete="new-password" required maxlength="128"></div>' : ''}
        ${errorBox}
        ${submit(first ? 'Save password and sign in' : 'Sign in')}
      </form>
      ${first ? '<button class="phone-link" id="backLogin">Back to sign in</button>' : '<p class="phone-help">First time? Use the temporary password from your owner. Ask the owner for a reset if it expires.</p>'}
      <div class="phone-brands">Alliance <span>·</span> Green Gallery</div>
    </section></main>`;
    const form = root.querySelector('form');
    const phoneEl = form.querySelector('#mobilePhone');
    const pass = form.querySelector('#mobilePassword');
    if (first) {
      phoneEl.value = first.phone;
      root.querySelector('#backLogin').onclick = () => login();
      pass.focus();
    }
    bindForm(form, async () => {
      let body;
      if (first) {
        if (pass.value !== form.querySelector('#repeatPassword').value) throw Error('Passwords do not match.');
        body = {...first, newPassword:pass.value};
      } else {
        body = {phone:phoneEl.value.trim(), password:pass.value};
      }
      const result = await request(base+'/login',body);
      if (result.changeRequired) return login(body);
      if (!result.user?.id) throw Error('Please try signing in again.');
      form.reset();
      launch();
    });
  }

  async function team({modal,apiFetch,esc,cloudUser,toast}) {
    const box = modal({title:'Mobile access',cls:'mini',body:'<div id="phoneTeam">Loading…</div>'});
    const host = box.el.querySelector('#phoneTeam');
    function showTemporary(data, name, phone) {
      host.innerHTML = `<div class="phone-form">
        <h3>Temporary password</h3>
        <p class="phone-description">For <b>${esc(name)}</b> · ${esc(phone)}</p>
        <code class="phone-temporary">${esc(data.temporaryPassword)}</code>
        <p class="phone-description">Shown once. Share it privately with the person you verified. They must choose their own password within 24 hours.</p>
        <p class="phone-description">Expires ${esc(new Date(data.expiresAt).toLocaleString('en-IN'))}.</p>
        <button class="btn btn-primary" id="finishInvite">Done</button>
      </div>`;
      host.querySelector('#finishInvite').onclick = () => {host.replaceChildren(); refresh();};
    }

    async function refresh() {
      try { await draw(); } catch (err) { host.textContent = err.message; }
    }
    async function draw() {
      const rows = await request(base + '/team', undefined, 'GET', apiFetch);
      const mine = rows.find(r => r.user_id === cloudUser.id);
      if (!mine) throw Error('Your owner account must be linked first.');
      const members = rows.filter(r => r.role === 'editor');
      function status(member) {
        if (!member.active) return 'Disabled';
        if (!member.temporary_until) return 'Active';
        return Date.parse(member.temporary_until) > Date.now() ? 'First sign-in pending' : 'Reset needed';
      }
      host.innerHTML = `<p class="phone-owner">Owner · ${esc(mine.phone)}</p>
        ${members.map((r,i)=>`<div class="phone-member">
          <div><strong>${esc(r.name)}</strong> · ${esc(r.phone)}<br>
          <span class="field-hint">${esc(JSON.parse(r.companies).map(c => business[c]).join(', '))} · ${status(r)}</span></div>
          <div class="phone-actions">
            ${r.active ? `<button class="btn btn-sm" data-index="${i}" data-action="reset">Reset password</button>` : ''}
            <button class="btn btn-sm" data-index="${i}" data-action="${r.active ? 'disable' : 'enable'}">${r.active ? 'Disable' : 'Enable'}</button>
          </div></div>`).join('')}
        <form class="phone-form"><h3>Approve a partner</h3>
          <div class="field"><label for="partnerName">Partner name</label><input id="partnerName" required maxlength="100" autocomplete="off"></div>
          ${phoneField.replace('autocomplete="tel"', 'autocomplete="off"')}
          <div class="phone-scopes">${cloudUser.companies.map(c => `<label><input type="checkbox" value="${esc(c)}" checked> ${esc(business[c])}</label>`).join('')}</div>
          <p class="phone-description">Editors can create, change or delete quotations, clients and products in these businesses. They cannot manage users or company settings.</p>
          <label class="phone-confirm"><input type="checkbox" required> I confirmed this number with the partner.</label>
          ${errorBox}${submit('Approve and issue password')}
        </form>`;
      host.querySelectorAll('[data-index]').forEach(btn => btn.onclick = async () => {
        const member = members[Number(btn.dataset.index)];
        const action = btn.dataset.action;
        const note = action==='disable' ? 'This ends their access.' : 'This issues a new temporary password.';
        if (!confirm(btn.textContent + ' for ' + member.name + '? ' + note)) return;
        const buttons = host.querySelectorAll('button');
        buttons.forEach(b=>b.disabled=true);
        try {
          const data = await request(base+'/partners/'+encodeURIComponent(member.user_id),{action},'PATCH',apiFetch);
          if (data.temporaryPassword) showTemporary(data,member.name,member.phone);
          else await refresh();
        } catch(err) { toast(err.message,'err'); buttons.forEach(b=>b.disabled=false); }
      });
      bindForm(host.querySelector('form'), async () => {
        const phone = host.querySelector('#mobilePhone').value.trim();
        const name = host.querySelector('#partnerName').value.trim();
        const companies = Array.from(host.querySelectorAll('.phone-scopes input:checked'), el=>el.value);
        if (!companies.length) throw Error('Choose at least one business.');
        if (!confirm('Approve ' + name + ' using ' + phone + ' for ' + companies.map(c=>business[c]).join(' and ') + '?')) return;
        const result = await request(base+'/partners',{phone,name,companies},'POST',apiFetch);
        showTemporary(result,name,phone);
      });
    }
    await refresh();
  }

  function launch() {
    root.innerHTML = '<div class="phone-stage"><div class="phone-loading"><img src="/icon.svg" width="44" height="44" alt="QuoteDesk"><span>Opening QuoteDesk…</span></div></div>';
    const script = document.createElement('script');
    script.src = '/api/ui/app.js';
    script.onerror = retry;
    document.body.appendChild(script);
  }
  function retry() {
    root.innerHTML = '<div class="phone-stage"><button class="btn btn-primary">Reconnect to QuoteDesk</button></div>';
    root.querySelector('button').onclick = () => location.reload();
  }
  async function boot() {
    const status = await request('/api/auth/status', undefined, 'GET');
    window.quoteDeskMobile.hosted = status.hosted === true;
    if (!status.mobileMode) return location.replace('/');
    const me = await fetch('/api/auth/me', {cache:'no-store',signal:AbortSignal.timeout(15000)});
    if (me.ok) return launch();
    const csrf = document.cookie.split(';').map(p => p.trim()).find(part => part.startsWith('qd_csrf='))?.slice(8);
    if (csrf) {
      const refreshed = await fetch('/api/auth/refresh', {method:'POST', headers:{'X-CSRF-Token':csrf}});
      if (refreshed.ok) return launch();
    }
    if (status.mobileMode !== 'password') return retry();
    login();
  }
  window.quoteDeskMobile = {team, hosted:false};
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  boot().catch(retry);
})();
