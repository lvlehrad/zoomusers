'use strict';

$(function () {
    const buttons = [];
    let busy = false;

    function addButton(parent, mobile) {
        const button = document.createElement('button');
        button.type = 'button';
        button.lang = 'fa';
        button.dir = 'rtl';
        button.className = 'nav-link d-flex align-items-center justify-content-center rounded-2 ' +
            (mobile ? 'p-2' : 'm-2 p-2');
        button.dataset.modeToggle = '';
        button.innerHTML = '<i class="fa fa-fw" aria-hidden="true"></i>';
        button.addEventListener('click', () => switchMode(!isDark(), true));
        buttons.push(button);
        if (mobile) parent.append(button);
        else parent.prepend(button);
    }

    function isDark() {
        return document.body.classList.contains('skin-darkly');
    }

    function refresh() {
        const dark = isDark();
        const label = dark ? 'تغییر به حالت روشن' : 'تغییر به حالت تیره';
        for (const button of buttons) {
            // Harmony moves the title into Bootstrap's tooltip after initialization.
            if (button.hasAttribute('data-bs-original-title')) {
                button.setAttribute('data-bs-original-title', label);
            } else {
                button.title = label;
            }
            button.setAttribute('aria-label', label);
            button.setAttribute('aria-disabled', String(busy));
            button.firstElementChild.className = 'fa fa-fw ' + (dark ? 'fa-sun' : 'fa-moon');
            button.firstElementChild.style.color = dark ? '#ffd166' : '';
        }
    }

    function switchMode(dark, remember) {
        if (busy) return;
        busy = true;
        refresh();
        const skin = dark ? 'darkly' : 'noskin';
        require(['forum/account/settings', 'hooks', 'alerts'], (settings, hooks, alerts) => {
            function finish(error) {
                hooks.off('action:skin.change', changed);
                window.removeEventListener('error', failed, true);
                busy = false;
                refresh();
                if (error) {
                    config.bootswatchSkin = isDark() ? 'darkly' : '';
                    alerts.error(error);
                }
            }
            function failed(event) {
                if (event.target instanceof HTMLLinkElement && event.target.href.includes('/assets/client')) {
                    event.target.remove();
                    finish('تغییر حالت نمایش ممکن نشد. لطفاً دوباره تلاش کنید.');
                }
            }
            function changed() {
                if (!app.user.uid && remember) {
                    const path = config.relative_path || '/';
                    document.cookie = 'forum-mode=' + skin + '; Path=' + path +
                        '; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
                }
                finish();
            }
            hooks.on('action:skin.change', changed);
            window.addEventListener('error', failed, true);
            settings.changeSkin(skin).catch(finish);
        });
    }

    document.querySelectorAll('.sidebar-toggle-container').forEach(el => addButton(el, false));
    document.querySelectorAll('.bottombar-nav-left').forEach(el => addButton(el, true));
    refresh();
    if (config.followSystemMode && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        switchMode(true, false);
    }
});
