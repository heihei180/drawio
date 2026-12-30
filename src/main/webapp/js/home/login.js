/**
 * Login page of the cloud storage (worker API /api/auth/login).
 */
(function()
{
	'use strict';

	var form = document.getElementById('login-form');
	var usernameInput = document.getElementById('login-username');
	var passwordInput = document.getElementById('login-password');
	var errorEl = document.getElementById('login-error');
	var submitBtn = document.getElementById('login-submit');

	/**
	 * Returns the redirect target from ?redirect= only if it is a local
	 * path (no protocol-relative or absolute URLs), else /home.html.
	 */
	function getRedirectTarget()
	{
		var params = new URLSearchParams(window.location.search);
		var target = params.get('redirect') || '';

		if (target.length > 1 && target.charAt(0) === '/' &&
			target.charAt(1) !== '/' && target.charAt(1) !== '\\')
		{
			return target;
		}

		return '/home.html';
	}

	function showError(message)
	{
		errorEl.textContent = message;
		errorEl.hidden = false;
	}

	// Already logged in: go straight to the target
	fetch('/api/auth/me', {credentials: 'same-origin'}).then(function(resp)
	{
		if (resp.ok)
		{
			window.location.replace(getRedirectTarget());
		}
	}).catch(function()
	{
		// Ignore, stay on login page
	});

	form.addEventListener('submit', function(e)
	{
		e.preventDefault();
		errorEl.hidden = true;
		submitBtn.disabled = true;
		submitBtn.textContent = '登录中…';

		fetch('/api/auth/login', {
			method: 'POST',
			headers: {'Content-Type': 'application/json'},
			credentials: 'same-origin',
			body: JSON.stringify({
				username: usernameInput.value.trim(),
				password: passwordInput.value
			})
		}).then(function(resp)
		{
			return resp.json().catch(function() { return null; }).then(function(data)
			{
				if (!resp.ok)
				{
					throw new Error((data && data.message) || ('登录失败 (' + resp.status + ')'));
				}

				window.location.replace(getRedirectTarget());
			});
		}).catch(function(err)
		{
			showError(err.message || '网络错误，请稍后重试');
			submitBtn.disabled = false;
			submitBtn.textContent = '登录';
		});
	});
})();
