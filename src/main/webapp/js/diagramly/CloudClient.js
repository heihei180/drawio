/**
 * MySQL cloud storage client: talks to drawio-server (/api/files) and
 * creates CloudFile instances. Loaded before App.js in Devel.js and built
 * into app.min.js by etc/build/build.xml.
 */
CloudClient = function(editorUi)
{
	mxEventSource.call(this);

	this.editorUi = editorUi;
};

//Extends mxEventSource
mxUtils.extend(CloudClient, mxEventSource);

/**
 * Base URL of the file API.
 */
CloudClient.prototype.baseUrl = '/api/files';

/**
 * File extension for new files.
 */
CloudClient.prototype.extension = '.drawio';

/**
 * Maximum file size in bytes.
 */
CloudClient.prototype.maxFileSize = 50 * 1024 * 1024;

/**
 * Sends a JSON request to the backend. success receives the parsed response
 * body (or null for an empty body). error receives an object with status,
 * code, message and optional version (for conflicts).
 */
CloudClient.prototype.request = function(method, url, body, success, error, contentType)
{
	var xhr = new XMLHttpRequest();
	xhr.open(method, url, true);
	xhr.withCredentials = true;

	if (body != null)
	{
		contentType = contentType || 'application/json';

		if (contentType == 'application/json')
		{
			body = JSON.stringify(body);
		}

		xhr.setRequestHeader('Content-Type', contentType);
	}

	xhr.onreadystatechange = function()
	{
		if (xhr.readyState == 4)
		{
			if (xhr.status >= 200 && xhr.status < 300)
			{
				var result = null;

				try
				{
					result = (xhr.responseText.length > 0) ? JSON.parse(xhr.responseText) : null;
				}
				catch (e)
				{
					// Ignore non-JSON responses
				}

				if (success != null)
				{
					success(result);
				}
			}
			else
			{
				var err = {status: xhr.status, message: mxResources.get('errorLoadingFile') || 'Request failed'};

				try
				{
					var parsed = JSON.parse(xhr.responseText);

					if (parsed != null)
					{
						if (parsed.message != null) err.message = parsed.message;
						if (parsed.code != null) err.code = parsed.code;
						if (parsed.version != null) err.version = parsed.version;
					}
				}
				catch (e)
				{
					// Keep default message
				}

				// Not logged in: go to the login page and come back afterwards
				if (xhr.status == 401 && window.location.pathname.indexOf('login.html') < 0)
				{
					var target = window.location.pathname + window.location.search + window.location.hash;
					window.location.href = 'login.html?redirect=' + encodeURIComponent(target);
					return;
				}

				if (error != null)
				{
					error(err);
				}
			}
		}
	};

	xhr.onerror = function()
	{
		if (error != null)
		{
			error({status: 0, code: 'network', message: mxResources.get('noResponse') || 'Network error'});
		}
	};

	xhr.send((body != null) ? body : null);
};

/**
 * Loads the file with the given ID and passes a CloudFile to success.
 */
CloudClient.prototype.getFile = function(id, success, error, asLibrary, checkExists)
{
	this.request('GET', this.baseUrl + '/' + encodeURIComponent(id), null, mxUtils.bind(this, function(data)
	{
		try
		{
			var meta = {
				id: data.id,
				name: data.name,
				version: data.version,
				size: data.size,
				hasThumbnail: !!data.hasThumbnail,
				createdAt: data.createdAt,
				updatedAt: data.updatedAt
			};

			var file = new CloudFile(this.editorUi, data.xml, meta);
			success(file);

			// Backfill the preview image for files saved before thumbnails existed
			if (!meta.hasThumbnail)
			{
				window.setTimeout(function()
				{
					file.uploadThumbnail();
				}, 1200);
			}
		}
		catch (e)
		{
			if (error != null)
			{
				error(e);
			}
		}
	}), error);
};

/**
 * Uploads the PNG thumbnail (bytes) of the file with the given ID.
 */
CloudClient.prototype.saveThumbnail = function(id, bytes, success, error)
{
	this.request('PUT', this.baseUrl + '/' + encodeURIComponent(id) + '/thumbnail', bytes, success, error, 'image/png');
};

/**
 * Writes the data of the given CloudFile to the backend and passes the new
 * metadata (including the incremented version) to success.
 */
CloudClient.prototype.saveFile = function(file, title, success, error, overwrite)
{
	var body = {
		xml: file.getData(),
		version: file.meta.version
	};

	if (title != null && title != file.meta.name)
	{
		body.name = title;
	}

	if (overwrite)
	{
		body.overwrite = true;
	}

	this.request('PUT', this.baseUrl + '/' + encodeURIComponent(file.getId()), body, success, error);
};

/**
 * Creates a new file in the backend and passes a CloudFile to success.
 */
CloudClient.prototype.insertFile = function(filename, data, success, error, asLibrary, folderId, base64Encoded, overwrite, active)
{
	var body = {name: filename, xml: data};

	if (folderId != null)
	{
		body.folderId = folderId;
	}

	this.request('POST', this.baseUrl, body, mxUtils.bind(this, function(meta)
	{
		success(new CloudFile(this.editorUi, data, meta));
	}), error);
};

/**
 * Renames or moves a file without touching its content.
 */
CloudClient.prototype.patchFile = function(id, fields, success, error)
{
	this.request('PATCH', this.baseUrl + '/' + encodeURIComponent(id), fields, success, error);
};

/**
 * Deletes a file (soft delete to the trash unless hard is true).
 */
CloudClient.prototype.deleteFile = function(id, hard, success, error)
{
	this.request('DELETE', this.baseUrl + '/' + encodeURIComponent(id) + (hard ? '?hard=1' : ''), null, success, error);
};
