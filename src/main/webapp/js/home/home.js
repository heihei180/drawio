/**
 * Home page of the MySQL cloud storage: file list like ProcessOn.
 * Talks to drawio-server REST API (/api/files).
 */
(function()
{
	'use strict';

	var API = '/api/files';
	var VIEW_TITLES = {all: '我的文件', recent: '最近编辑', trash: '回收站'};
	var state = {view: 'all', q: '', loading: false, requestId: 0, user: null, folderId: null, path: []};
	var redirecting = false;
	var dragState = null;

	var grid = document.getElementById('grid');
	var empty = document.getElementById('empty');
	var emptyText = document.getElementById('empty-text');
	var breadcrumb = document.getElementById('breadcrumb');
	var folderSection = document.getElementById('folder-section');
	var folderGrid = document.getElementById('folder-grid');
	var fileSectionTitle = document.getElementById('file-section-title');
	var btnNewFolder = document.getElementById('btn-new-folder');
	var viewCount = document.getElementById('view-count');
	var searchInput = document.getElementById('search-input');
	var modalMask = document.getElementById('modal-mask');
	var modalTitle = document.getElementById('modal-title');
	var modalBody = document.getElementById('modal-body');
	var modalConfirm = document.getElementById('modal-confirm');
	var modalCancel = document.getElementById('modal-cancel');
	var userNameEl = document.getElementById('user-name');
	var btnLogout = document.getElementById('btn-logout');
	var btnUsers = document.getElementById('btn-users');
	var btnPassword = document.getElementById('btn-password');
	var modalBox = modalMask.querySelector('.modal');

	var modalSubmit = null;
	var searchTimer = null;

	/* ---------- API ---------- */

	function apiRequest(method, url, body)
	{
		var options = {method: method, headers: {}, credentials: 'same-origin'};

		if (body !== undefined)
		{
			options.headers['Content-Type'] = 'application/json';
			options.body = JSON.stringify(body);
		}

		return fetch(url, options).then(function(resp)
		{
			return resp.json().catch(function() { return null; }).then(function(data)
			{
				if (!resp.ok)
				{
					if (resp.status === 401)
					{
						redirectToLogin();
					}
					var err = new Error((data && data.message) || ('请求失败 (' + resp.status + ')'));
					err.status = resp.status;
					throw err;
				}
				return data;
			});
		});
	}

	/* ---------- Helpers ---------- */

	function formatTime(iso)
	{
		if (!iso) return '';
		var d = new Date(iso);

		if (isNaN(d.getTime())) return '';

		var now = new Date();
		var diff = (now.getTime() - d.getTime()) / 1000;

		if (diff < 60) return '刚刚';
		if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
		if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
		if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' 天前';

		function pad(n) { return (n < 10 ? '0' : '') + n; }

		return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
			' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
	}

	function formatSize(bytes)
	{
		if (bytes == null) return '';
		if (bytes < 1024) return bytes + ' B';
		if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
		return (bytes / 1024 / 1024).toFixed(1) + ' MB';
	}

	function hashCode(str)
	{
		var hash = 0;

		for (var i = 0; i < str.length; i++)
		{
			hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
		}

		return Math.abs(hash);
	}

	var PALETTES = [
		['#eff6ff', '#bfdbfe', '#2563eb', '#93c5fd'],
		['#f0fdf4', '#bbf7d0', '#16a34a', '#86efac'],
		['#fef3c7', '#fde68a', '#d97706', '#fcd34d'],
		['#faf5ff', '#e9d5ff', '#9333ea', '#d8b4fe'],
		['#fff1f2', '#fecdd3', '#e11d48', '#fda4af'],
		['#ecfeff', '#a5f3fc', '#0891b2', '#67e8f9']
	];

	function makePlaceholder(id)
	{
		var p = PALETTES[hashCode(String(id)) % PALETTES.length];
		var wrap = document.createElement('div');
		wrap.style.width = '100%';
		wrap.style.height = '100%';
		wrap.style.display = 'flex';
		wrap.style.alignItems = 'center';
		wrap.style.justifyContent = 'center';
		wrap.style.background = 'linear-gradient(135deg, ' + p[0] + ' 0%, #ffffff 100%)';

		// Static SVG markup only (no user data)
		wrap.innerHTML =
			'<svg viewBox="0 0 180 110" width="85%" height="85%" aria-hidden="true">' +
				'<rect x="14" y="16" width="58" height="28" rx="6" fill="' + p[1] + '"/>' +
				'<rect x="22" y="24" width="42" height="4" rx="2" fill="' + p[2] + '" opacity="0.7"/>' +
				'<rect x="22" y="32" width="26" height="4" rx="2" fill="' + p[2] + '" opacity="0.35"/>' +
				'<rect x="108" y="16" width="58" height="28" rx="6" fill="' + p[3] + '"/>' +
				'<rect x="116" y="24" width="42" height="4" rx="2" fill="' + p[2] + '" opacity="0.7"/>' +
				'<rect x="116" y="32" width="26" height="4" rx="2" fill="' + p[2] + '" opacity="0.35"/>' +
				'<rect x="60" y="66" width="60" height="28" rx="6" fill="' + p[1] + '"/>' +
				'<rect x="68" y="74" width="44" height="4" rx="2" fill="' + p[2] + '" opacity="0.7"/>' +
				'<rect x="68" y="82" width="28" height="4" rx="2" fill="' + p[2] + '" opacity="0.35"/>' +
				'<path d="M43 44 L43 55 L90 55 L90 66" fill="none" stroke="' + p[2] + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>' +
				'<path d="M137 44 L137 55 L90 55" fill="none" stroke="' + p[2] + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>' +
			'</svg>';

		return wrap;
	}

	function iconSvg(kind)
	{
		if (kind === 'edit')
		{
			return '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M13 6l4 4" stroke="currentColor" stroke-width="2"/></svg>';
		}
		if (kind === 'delete')
		{
			return '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
		}
		if (kind === 'restore')
		{
			return '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2-5.3M4 5v4h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
		}
		return '';
	}

	function editorUrl(id)
	{
		// Uses the bundled app.min.js built by `ant -f etc/build/build.xml app`.
		// Append &dev=1 to load the unminified sources instead.
		return 'index.html?cloud=1&splash=0&home=0#N' + encodeURIComponent(id);
	}

	function redirectToLogin()
	{
		if (redirecting) return;
		redirecting = true;
		var target = window.location.pathname + window.location.search + window.location.hash;
		window.location.href = 'login.html?redirect=' + encodeURIComponent(target);
	}

	function openFile(id)
	{
		window.location.href = editorUrl(id);
	}

	function selectView(view)
	{
		state.view = view;
		document.querySelectorAll('.nav-item').forEach(function(item)
		{
			item.classList.toggle('active', item.getAttribute('data-view') === view);
		});
	}

	function readLocationFromUrl()
	{
		var params = new URLSearchParams(window.location.search);
		var view = params.get('view');
		var folder = params.get('folder');

		return {
			view: (view === 'recent' || view === 'trash') ? view : 'all',
			folderId: (folder != null && folder.length > 0) ? folder : null
		};
	}

	function buildHomeUrl()
	{
		var params = [];

		if (state.view !== 'all')
		{
			params.push('view=' + encodeURIComponent(state.view));
		}
		else if (state.folderId != null)
		{
			params.push('folder=' + encodeURIComponent(state.folderId));
		}

		return 'home.html' + (params.length > 0 ? '?' + params.join('&') : '');
	}

	/**
	 * Keeps the address bar in sync with the current view/folder so that a
	 * refresh or a shared link opens the same folder.
	 */
	function syncUrl(replace)
	{
		try
		{
			if (replace)
			{
				window.history.replaceState(null, '', buildHomeUrl());
			}
			else
			{
				window.history.pushState(null, '', buildHomeUrl());
			}
		}
		catch (e)
		{
			// Ignore history errors
		}
	}

	function loadFolderFromLocation(folderId)
	{
		apiRequest('GET', '/api/folders/' + encodeURIComponent(folderId)).then(function(data)
		{
			state.folderId = folderId;
			state.path = data.path || [];
			loadList();
		}).catch(function()
		{
			// Folder deleted or invalid: back to root
			state.folderId = null;
			state.path = [];
			syncUrl(true);
			loadList();
		});
	}

	function initLocation()
	{
		var loc = readLocationFromUrl();
		selectView(loc.view);

		if (loc.view !== 'all' || loc.folderId == null)
		{
			state.folderId = null;
			state.path = [];
			loadList();
			return;
		}

		loadFolderFromLocation(loc.folderId);
	}

	/* ---------- Modal ---------- */

	function openModal(options)
	{
		modalTitle.textContent = options.title || '';
		modalBody.innerHTML = '';
		modalBox.classList.toggle('wide', !!options.wide);

		var input = null;
		var buildSubmit = null;

		if (options.build)
		{
			buildSubmit = options.onConfirm || null;
			options.build(modalBody);
		}
		else if (options.input)
		{
			input = document.createElement('input');
			input.className = 'modal-input';
			input.type = 'text';
			input.maxLength = 255;
			input.value = options.value || '';
			input.placeholder = options.placeholder || '';
			modalBody.appendChild(input);
		}
		else if (options.message)
		{
			modalBody.textContent = options.message;
		}

		modalConfirm.textContent = options.confirmText || '确定';
		modalConfirm.className = 'btn ' + (options.danger ? 'btn-danger' : 'btn-primary');
		modalConfirm.hidden = !!options.hideConfirm;
		modalCancel.hidden = !!options.hideCancel;
		modalSubmit = function()
		{
			if (options.build)
			{
				if (buildSubmit)
				{
					buildSubmit();
				}
				else
				{
					closeModal();
				}
				return;
			}

			var value = (input !== null) ? input.value.trim() : null;

			if (options.input && value.length === 0)
			{
				input.focus();
				return;
			}

			closeModal();
			options.onConfirm(value);
		};

		modalMask.hidden = false;

		if (input !== null)
		{
			input.focus();
			input.select();
		}
	}

	function closeModal()
	{
		modalMask.hidden = true;
		modalBox.classList.remove('wide');
		modalSubmit = null;
	}

	modalConfirm.addEventListener('click', function()
	{
		if (modalSubmit) modalSubmit();
	});
	modalCancel.addEventListener('click', closeModal);
	modalMask.addEventListener('click', function(e)
	{
		if (e.target === modalMask) closeModal();
	});
	document.addEventListener('keydown', function(e)
	{
		if (e.key === 'Escape' && !modalMask.hidden)
		{
			closeModal();
		}
		else if (e.key === 'Enter' && !modalMask.hidden && modalSubmit &&
			document.activeElement && document.activeElement.tagName === 'INPUT' &&
			modalBody.querySelectorAll('input, select').length === 1)
		{
			modalSubmit();
		}
	});

	/* ---------- Account ---------- */

	function openChangePassword()
	{
		var oldInput, newInput, confirmInput;

		openModal({
			title: '修改密码',
			confirmText: '保存',
			build: function(body)
			{
				function addField(label, type)
				{
					var wrap = document.createElement('label');
					wrap.className = 'modal-field';
					var span = document.createElement('span');
					span.textContent = label;
					var input = document.createElement('input');
					input.type = type;
					input.autocomplete = 'off';
					wrap.appendChild(span);
					wrap.appendChild(input);
					body.appendChild(wrap);
					return input;
				}

				oldInput = addField('原密码', 'password');
				newInput = addField('新密码（至少 6 位）', 'password');
				confirmInput = addField('确认新密码', 'password');
				oldInput.focus();
			},
			onConfirm: function()
			{
				if (newInput.value.length < 6)
				{
					alert('新密码至少需要 6 位');
					return;
				}
				if (newInput.value !== confirmInput.value)
				{
					alert('两次输入的新密码不一致');
					return;
				}

				apiRequest('POST', '/api/auth/change-password', {
					oldPassword: oldInput.value,
					newPassword: newInput.value
				}).then(function()
				{
					closeModal();
					alert('密码已修改');
				}).catch(function(err)
				{
					alert('修改失败：' + err.message);
				});
			}
		});
	}

	function openUserAdmin()
	{
		var listEl;

		function reloadUsers()
		{
			apiRequest('GET', '/api/users').then(function(data)
			{
				renderUsers(data.users || []);
			}).catch(function(err)
			{
				listEl.textContent = '加载用户失败：' + err.message;
			});
		}

		function renderUsers(users)
		{
			listEl.innerHTML = '';

			if (users.length === 0)
			{
				listEl.textContent = '暂无用户';
				return;
			}

			users.forEach(function(item)
			{
				var row = document.createElement('div');
				row.className = 'user-row' + (item.disabled ? ' disabled' : '');

				var name = document.createElement('span');
				name.className = 'user-row-name';
				name.textContent = item.username;
				row.appendChild(name);

				var meta = document.createElement('span');
				meta.className = 'user-row-meta';

				var roleBadge = document.createElement('span');
				roleBadge.className = 'badge ' + ((item.role === 'admin') ? 'badge-admin' : 'badge-user');
				roleBadge.textContent = (item.role === 'admin') ? '管理员' : '普通用户';
				meta.appendChild(roleBadge);

				var statusBadge = document.createElement('span');
				statusBadge.className = 'badge ' + (item.disabled ? 'badge-disabled' : 'badge-enabled');
				statusBadge.textContent = item.disabled ? '已禁用' : '正常';
				meta.appendChild(statusBadge);

				var isSelf = (state.user != null && state.user.id === item.id);

				var pwdBtn = document.createElement('button');
				pwdBtn.type = 'button';
				pwdBtn.className = 'btn btn-ghost';
				pwdBtn.textContent = '重置密码';
				pwdBtn.addEventListener('click', function()
				{
					var pwd = window.prompt('为用户「' + item.username + '」设置新密码（至少 6 位）：');
					if (pwd === null) return;
					if (pwd.length < 6) { alert('密码至少需要 6 位'); return; }
					apiRequest('PATCH', '/api/users/' + encodeURIComponent(item.id), {password: pwd})
						.then(function() { alert('密码已重置'); reloadUsers(); })
						.catch(function(err) { alert('重置失败：' + err.message); });
				});
				meta.appendChild(pwdBtn);

				var toggleBtn = document.createElement('button');
				toggleBtn.type = 'button';
				toggleBtn.className = 'btn btn-ghost';
				toggleBtn.textContent = item.disabled ? '启用' : '禁用';
				if (isSelf)
				{
					toggleBtn.disabled = true;
					toggleBtn.title = '不能禁用自己的账号';
				}
				toggleBtn.addEventListener('click', function()
				{
					apiRequest('PATCH', '/api/users/' + encodeURIComponent(item.id), {disabled: !item.disabled})
						.then(function() { reloadUsers(); })
						.catch(function(err) { alert('操作失败：' + err.message); });
				});
				meta.appendChild(toggleBtn);

				row.appendChild(meta);
				listEl.appendChild(row);
			});
		}

		openModal({
			title: '用户管理',
			wide: true,
			hideCancel: true,
			confirmText: '关闭',
			build: function(body)
			{
				var wrap = document.createElement('div');
				wrap.className = 'user-admin';

				var form = document.createElement('div');
				form.className = 'user-create';
				var formTitle = document.createElement('div');
				formTitle.className = 'user-create-title';
				formTitle.textContent = '新增用户';
				form.appendChild(formTitle);

				var usernameInput = document.createElement('input');
				usernameInput.type = 'text';
				usernameInput.placeholder = '用户名（2-32 位）';
				usernameInput.maxLength = 32;
				form.appendChild(usernameInput);

				var passwordInput = document.createElement('input');
				passwordInput.type = 'password';
				passwordInput.placeholder = '初始密码（至少 6 位）';
				passwordInput.autocomplete = 'new-password';
				form.appendChild(passwordInput);

				var roleSelect = document.createElement('select');
				var optUser = document.createElement('option');
				optUser.value = 'user';
				optUser.textContent = '普通用户';
				roleSelect.appendChild(optUser);
				var optAdmin = document.createElement('option');
				optAdmin.value = 'admin';
				optAdmin.textContent = '管理员';
				roleSelect.appendChild(optAdmin);
				form.appendChild(roleSelect);

				var createBtn = document.createElement('button');
				createBtn.type = 'button';
				createBtn.className = 'btn btn-primary';
				createBtn.textContent = '创建';
				createBtn.addEventListener('click', function()
				{
					var username = usernameInput.value.trim();
					if (username.length < 2) { alert('用户名需为 2-32 位'); return; }
					if (passwordInput.value.length < 6) { alert('初始密码至少需要 6 位'); return; }

					apiRequest('POST', '/api/users', {
						username: username,
						password: passwordInput.value,
						role: roleSelect.value
					}).then(function()
					{
						usernameInput.value = '';
						passwordInput.value = '';
						roleSelect.value = 'user';
						reloadUsers();
					}).catch(function(err) { alert('创建失败：' + err.message); });
				});
				form.appendChild(createBtn);
				wrap.appendChild(form);

				listEl = document.createElement('div');
				listEl.className = 'user-list';
				listEl.textContent = '加载中…';
				wrap.appendChild(listEl);

				body.appendChild(wrap);
				reloadUsers();
			}
		});
	}

	/* ---------- Actions ---------- */

	function createFile()
	{
		var body = {name: '未命名图表'};

		if (state.view === 'all' && state.folderId != null)
		{
			body.folderId = state.folderId;
		}

		apiRequest('POST', API, body).then(function(meta)
		{
			openFile(meta.id);
		}).catch(function(err)
		{
			alert('新建失败：' + err.message);
		});
	}

	function createFolder()
	{
		openModal({
			title: '新建文件夹',
			input: true,
			value: '',
			placeholder: '文件夹名称',
			confirmText: '创建',
			onConfirm: function(name)
			{
				var body = {name: name};

				if (state.view === 'all')
				{
					body.parentId = state.folderId;
				}

				apiRequest('POST', '/api/folders', body).then(function()
				{
					if (state.view !== 'all')
					{
						selectView('all');
						state.folderId = null;
						state.path = [];
						syncUrl(true);
					}
					loadList();
				}).catch(function(err)
				{
					alert('创建文件夹失败：' + err.message);
				});
			}
		});
	}

	function renameFolder(folder)
	{
		openModal({
			title: '重命名文件夹',
			input: true,
			value: folder.name,
			placeholder: '文件夹名称',
			confirmText: '保存',
			onConfirm: function(name)
			{
				if (name === folder.name) return;

				apiRequest('PATCH', '/api/folders/' + encodeURIComponent(folder.id), {name: name})
					.then(function() { loadList(); })
					.catch(function(err) { alert('重命名失败：' + err.message); });
			}
		});
	}

	function deleteFolder(folder)
	{
		openModal({
			title: '删除文件夹',
			message: '确定删除文件夹“' + folder.name + '”吗？其中的内容会移动到上一级文件夹。',
			confirmText: '删除',
			danger: true,
			onConfirm: function()
			{
				apiRequest('DELETE', '/api/folders/' + encodeURIComponent(folder.id))
					.then(function() { loadList(); })
					.catch(function(err) { alert('删除失败：' + err.message); });
			}
		});
	}

	function enterFolder(id)
	{
		if (id == null)
		{
			state.folderId = null;
			state.path = [];
			syncUrl(false);
			loadList();
			return;
		}

		apiRequest('GET', '/api/folders/' + encodeURIComponent(id)).then(function(data)
		{
			state.folderId = id;
			state.path = data.path || [];
			syncUrl(false);
			loadList();
		}).catch(function(err)
		{
			alert('打开文件夹失败：' + err.message);
			state.folderId = null;
			state.path = [];
			syncUrl(true);
			loadList();
		});
	}

	function renameFile(item)
	{
		openModal({
			title: '重命名',
			input: true,
			value: item.name,
			placeholder: '图表名称',
			confirmText: '保存',
			onConfirm: function(name)
			{
				if (name === item.name) return;

				apiRequest('PATCH', API + '/' + encodeURIComponent(item.id), {name: name})
					.then(function() { loadList(); })
					.catch(function(err) { alert('重命名失败：' + err.message); });
			}
		});
	}

	function deleteFile(item)
	{
		openModal({
			title: '删除图表',
			message: '确定将“' + item.name + '”移到回收站吗？',
			confirmText: '删除',
			danger: true,
			onConfirm: function()
			{
				apiRequest('DELETE', API + '/' + encodeURIComponent(item.id))
					.then(function() { loadList(); })
					.catch(function(err) { alert('删除失败：' + err.message); });
			}
		});
	}

	function restoreFile(item)
	{
		apiRequest('POST', API + '/' + encodeURIComponent(item.id) + '/restore')
			.then(function() { loadList(); })
			.catch(function(err) { alert('恢复失败：' + err.message); });
	}

	function hardDeleteFile(item)
	{
		openModal({
			title: '彻底删除',
			message: '“' + item.name + '”将被彻底删除且无法恢复，确定继续吗？',
			confirmText: '彻底删除',
			danger: true,
			onConfirm: function()
			{
				apiRequest('DELETE', API + '/' + encodeURIComponent(item.id) + '?hard=1')
					.then(function() { loadList(); })
					.catch(function(err) { alert('删除失败：' + err.message); });
			}
		});
	}

	/* ---------- Drag and drop ---------- */

	function startDrag(e, type, id)
	{
		dragState = {type: type, id: id};
		e.dataTransfer.effectAllowed = 'move';

		try
		{
			e.dataTransfer.setData('text/plain', type + ':' + id);
		}
		catch (err)
		{
			// Ignore browsers that restrict dataTransfer on dragstart
		}
	}

	function endDrag()
	{
		dragState = null;
		document.querySelectorAll('.drop-target').forEach(function(el)
		{
			el.classList.remove('drop-target');
		});
	}

	function canDrop(drag, targetFolderId)
	{
		if (drag == null) return false;
		if (drag.type === 'folder' && drag.id === targetFolderId) return false;
		return true;
	}

	function dropInto(targetFolderId)
	{
		var drag = dragState;
		dragState = null;

		if (drag == null) return;
		if (drag.type === 'folder' && drag.id === targetFolderId) return;

		var req = (drag.type === 'file') ?
			apiRequest('PATCH', API + '/' + encodeURIComponent(drag.id), {folderId: targetFolderId}) :
			apiRequest('PATCH', '/api/folders/' + encodeURIComponent(drag.id), {parentId: targetFolderId});

		req.then(function() { loadList(); })
			.catch(function(err) { alert('移动失败：' + err.message); });
	}

	function attachDropTarget(el, getFolderId)
	{
		el.addEventListener('dragover', function(e)
		{
			if (canDrop(dragState, getFolderId()))
			{
				e.preventDefault();
				e.dataTransfer.dropEffect = 'move';
				el.classList.add('drop-target');
			}
		});
		el.addEventListener('dragleave', function()
		{
			el.classList.remove('drop-target');
		});
		el.addEventListener('drop', function(e)
		{
			e.preventDefault();
			el.classList.remove('drop-target');
			dropInto(getFolderId());
		});
	}

	/* ---------- Rendering ---------- */

	function renderFolderCard(folder)
	{
		var card = document.createElement('div');
		card.className = 'folder-card';
		card.setAttribute('draggable', 'true');

		card.addEventListener('dragstart', function(e) { startDrag(e, 'folder', folder.id); });
		card.addEventListener('dragend', endDrag);
		attachDropTarget(card, function() { return folder.id; });

		var main = document.createElement('button');
		main.type = 'button';
		main.className = 'folder-card-main';
		main.title = folder.name;

		var icon = document.createElement('span');
		icon.className = 'folder-icon';
		icon.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6c.5 0 1 .2 1.4.6l1.4 1.4h6.6A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11z" fill="#fbbf24"/></svg>';
		main.appendChild(icon);

		var nameEl = document.createElement('span');
		nameEl.className = 'folder-name';
		nameEl.textContent = folder.name;
		main.appendChild(nameEl);

		var count = document.createElement('span');
		count.className = 'folder-count';
		count.textContent = (folder.itemCount || 0) + ' 项';
		main.appendChild(count);

		main.addEventListener('click', function() { enterFolder(folder.id); });
		card.appendChild(main);

		var actions = document.createElement('div');
		actions.className = 'folder-card-actions';

		function addBtn(kind, title, handler, danger)
		{
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'icon-btn' + (danger ? ' danger' : '');
			btn.title = title;
			btn.setAttribute('aria-label', title);
			btn.innerHTML = iconSvg(kind);
			btn.addEventListener('click', function(e)
			{
				e.stopPropagation();
				handler();
			});
			actions.appendChild(btn);
		}

		addBtn('edit', '重命名', function() { renameFolder(folder); }, false);
		addBtn('delete', '删除', function() { deleteFolder(folder); }, true);
		card.appendChild(actions);

		return card;
	}

	function renderBreadcrumb()
	{
		function addCrumb(name, folderId, current)
		{
			var el = document.createElement('button');
			el.type = 'button';
			el.className = 'crumb' + (current ? ' current' : '');
			el.textContent = name;
			el.title = name;

			if (current)
			{
				el.setAttribute('aria-current', 'page');
			}
			else
			{
				el.addEventListener('click', function() { enterFolder(folderId); });
				attachDropTarget(el, function() { return folderId; });
			}

			breadcrumb.appendChild(el);
		}

		function addSeparator()
		{
			var sep = document.createElement('span');
			sep.className = 'crumb-sep';
			sep.textContent = '/';
			breadcrumb.appendChild(sep);
		}

		breadcrumb.innerHTML = '';

		if (state.view !== 'all')
		{
			var label = document.createElement('span');
			label.className = 'crumb current';
			label.textContent = VIEW_TITLES[state.view] || '';
			breadcrumb.appendChild(label);
			return;
		}

		addCrumb('我的文件', null, state.folderId == null);

		state.path.forEach(function(item, index)
		{
			addSeparator();
			addCrumb(item.name, item.id, index === state.path.length - 1);
		});

		if (state.q.length > 0)
		{
			addSeparator();
			var searchLabel = document.createElement('span');
			searchLabel.className = 'crumb current';
			searchLabel.textContent = '搜索“' + state.q + '”';
			breadcrumb.appendChild(searchLabel);
		}
	}

	/* ---------- Rendering ---------- */

	function renderCard(item)
	{
		var card = document.createElement('div');
		card.className = 'card';

		var thumb = document.createElement('button');
		thumb.type = 'button';
		thumb.className = 'card-thumb';
		thumb.title = item.name;

		if (item.hasThumbnail)
		{
			var img = document.createElement('img');
			img.src = API + '/' + encodeURIComponent(item.id) + '/thumbnail?t=' + Date.now();
			img.alt = item.name;
			img.onerror = function()
			{
				img.parentNode.replaceChild(makePlaceholder(item.id), img);
			};
			thumb.appendChild(img);
		}
		else
		{
			thumb.appendChild(makePlaceholder(item.id));
		}

		if (state.view !== 'trash')
		{
			thumb.addEventListener('click', function() { openFile(item.id); });
		}

		var info = document.createElement('div');
		info.className = 'card-info';

		var nameRow = document.createElement('div');
		nameRow.className = 'card-name-row';

		var nameEl = document.createElement('button');
		nameEl.type = 'button';
		nameEl.className = 'card-name';
		nameEl.textContent = item.name;
		nameEl.title = item.name;

		if (state.view !== 'trash')
		{
			nameEl.addEventListener('click', function() { openFile(item.id); });
		}

		var actions = document.createElement('div');
		actions.className = 'card-actions';

		function addIconButton(kind, title, handler, danger)
		{
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'icon-btn' + (danger ? ' danger' : '');
			btn.title = title;
			btn.setAttribute('aria-label', title);
			btn.innerHTML = iconSvg(kind);
			btn.addEventListener('click', function(e)
			{
				e.stopPropagation();
				handler();
			});
			actions.appendChild(btn);
		}

		if (state.view === 'trash')
		{
			addIconButton('restore', '恢复', function() { restoreFile(item); }, false);
			addIconButton('delete', '彻底删除', function() { hardDeleteFile(item); }, true);
		}
		else
		{
			addIconButton('edit', '重命名', function() { renameFile(item); }, false);
			addIconButton('delete', '删除', function() { deleteFile(item); }, true);
		}

		nameRow.appendChild(nameEl);
		nameRow.appendChild(actions);
		info.appendChild(nameRow);

		var meta = document.createElement('div');
		meta.className = 'card-meta';
		meta.textContent = '更新于 ' + formatTime(item.updatedAt) +
			(item.size != null ? ' · ' + formatSize(item.size) : '');
		info.appendChild(meta);

		card.appendChild(thumb);
		card.appendChild(info);

		if (state.view === 'all' && state.q.length === 0)
		{
			// In folder browsing: files can be dragged to folder cards or breadcrumb crumbs
			card.setAttribute('draggable', 'true');
			card.addEventListener('dragstart', function(e) { startDrag(e, 'file', item.id); });
			card.addEventListener('dragend', endDrag);
		}

		return card;
	}

	function renderView(folders, files, total)
	{
		var browsing = (state.view === 'all' && state.q.length === 0);
		var showFolders = browsing && folders.length > 0;
		var isEmpty = folders.length === 0 && files.length === 0;

		folderGrid.innerHTML = '';
		grid.innerHTML = '';

		folderSection.hidden = !showFolders;
		fileSectionTitle.hidden = !showFolders;
		grid.hidden = (files.length === 0);
		empty.hidden = !isEmpty;

		folders.forEach(function(folder) { folderGrid.appendChild(renderFolderCard(folder)); });
		files.forEach(function(item) { grid.appendChild(renderCard(item)); });

		if (isEmpty)
		{
			var msg;

			if (state.q.length > 0)
			{
				msg = '没有找到匹配的图表';
			}
			else if (state.view === 'trash')
			{
				msg = '回收站是空的';
			}
			else if (state.view === 'recent')
			{
				msg = '还没有图表';
			}
			else if (state.folderId != null)
			{
				msg = '这个文件夹还是空的，点击右上角创建图表或文件夹吧';
			}
			else
			{
				msg = '还没有图表，点击上方按钮创建第一个吧';
			}

			emptyText.textContent = msg;
			document.getElementById('btn-empty-new').hidden = (state.q.length > 0 || state.view === 'trash');
		}

		renderBreadcrumb();
		btnNewFolder.hidden = (state.view !== 'all' || state.q.length > 0);
		viewCount.textContent = (total != null) ? '共 ' + total + ' 个文件' : '';
	}

	/* ---------- Data loading ---------- */

	function loadList()
	{
		var requestId = ++state.requestId;
		var isAll = (state.view === 'all');
		var searching = state.q.length > 0;
		var params = [];

		if (state.view === 'trash')
		{
			params.push('trash=1');
		}
		if (searching)
		{
			params.push('q=' + encodeURIComponent(state.q));
		}
		if (state.view === 'recent')
		{
			params.push('pageSize=12');
		}
		if (isAll && !searching)
		{
			params.push('folderId=' + encodeURIComponent(state.folderId || 'root'));
		}

		var filesUrl = API + (params.length > 0 ? '?' + params.join('&') : '');
		var foldersReq = (isAll && !searching) ?
			apiRequest('GET', '/api/folders?parentId=' + encodeURIComponent(state.folderId || 'root')) :
			Promise.resolve({folders: []});

		renderBreadcrumb();
		btnNewFolder.hidden = (state.view !== 'all' || searching);
		folderSection.hidden = true;
		fileSectionTitle.hidden = true;
		grid.innerHTML = '<div class="loading">加载中…</div>';
		grid.hidden = false;
		empty.hidden = true;

		Promise.all([apiRequest('GET', filesUrl), foldersReq]).then(function(results)
		{
			if (requestId !== state.requestId) return;

			var data = results[0];
			var folders = (results[1] && results[1].folders) || [];
			renderView(folders, data.items || [], data.total);
		}).catch(function(err)
		{
			if (requestId !== state.requestId) return;

			folderSection.hidden = true;
			fileSectionTitle.hidden = true;
			grid.innerHTML = '';
			grid.hidden = true;
			empty.hidden = false;
			emptyText.textContent = '加载失败：' + err.message;
			document.getElementById('btn-empty-new').hidden = true;
			viewCount.textContent = '';
		});
	}

	/* ---------- Events ---------- */

	document.querySelectorAll('.nav-item').forEach(function(btn)
	{
		btn.addEventListener('click', function()
		{
			selectView(btn.getAttribute('data-view'));
			state.folderId = null;
			state.path = [];
			syncUrl(false);
			loadList();
		});
	});

	window.addEventListener('popstate', function()
	{
		if (state.user == null)
		{
			return;
		}

		var loc = readLocationFromUrl();
		selectView(loc.view);

		if (loc.view !== 'all' || loc.folderId == null)
		{
			state.folderId = null;
			state.path = [];
			loadList();
			return;
		}

		loadFolderFromLocation(loc.folderId);
	});

	searchInput.addEventListener('input', function()
	{
		clearTimeout(searchTimer);
		searchTimer = setTimeout(function()
		{
			state.q = searchInput.value.trim();
			loadList();
		}, 250);
	});

	document.getElementById('btn-new').addEventListener('click', createFile);
	document.getElementById('btn-empty-new').addEventListener('click', createFile);
	btnNewFolder.addEventListener('click', createFolder);

	btnLogout.addEventListener('click', function()
	{
		fetch('/api/auth/logout', {method: 'POST', credentials: 'same-origin'})
			.catch(function() {})
			.then(function()
			{
				window.location.href = 'login.html';
			});
	});

	btnPassword.addEventListener('click', openChangePassword);
	btnUsers.addEventListener('click', openUserAdmin);

	function initAuth()
	{
		fetch('/api/auth/me', {credentials: 'same-origin'}).then(function(resp)
		{
			if (resp.status === 401)
			{
				redirectToLogin();
				return;
			}
			if (!resp.ok)
			{
				throw new Error('无法验证登录状态，请刷新重试');
			}

			return resp.json().then(function(data)
			{
				if (data && data.user)
				{
					state.user = data.user;
					userNameEl.textContent = data.user.username;
					btnUsers.hidden = (data.user.role !== 'admin');
					initLocation();
				}
			});
		}).catch(function(err)
		{
			if (redirecting) return;
			grid.innerHTML = '';
			grid.hidden = true;
			empty.hidden = false;
			emptyText.textContent = '加载失败：' + err.message;
			document.getElementById('btn-empty-new').hidden = true;
		});
	}

	initAuth();
})();
