/**
 * File stored in the MySQL backend of drawio-server (see CloudClient.js).
 * Extends DrawioFile; the server keeps a version per file used as etag for
 * optimistic locking on save.
 */
CloudFile = function(ui, data, meta)
{
	DrawioFile.call(this, ui, data);

	this.meta = meta;
	this.peer = this.ui.cloud;
};

//Extends mxEventSource
mxUtils.extend(CloudFile, DrawioFile);

/**
 * Returns the ID of the file on the backend.
 */
CloudFile.prototype.getId = function()
{
	return this.meta.id;
};

/**
 * Returns the hash of the file, the prefix N followed by the ID.
 */
CloudFile.prototype.getHash = function()
{
	return 'N' + this.getId();
};

/**
 * Returns App.MODE_CLOUD.
 */
CloudFile.prototype.getMode = function()
{
	return App.MODE_CLOUD;
};

/**
 * Returns the name of the file.
 */
CloudFile.prototype.getTitle = function()
{
	return this.meta.name;
};

/**
 * Returns true since files of the MySQL backend are editable.
 */
CloudFile.prototype.isEditable = function()
{
	return true;
};

/**
 * Returns true since files of the MySQL backend can be renamed.
 */
CloudFile.prototype.isRenamable = function()
{
	return true;
};

/**
 * Returns false since polling sync is not supported by the backend.
 */
CloudFile.prototype.isSyncSupported = function()
{
	return false;
};

/**
 * Returns false since the backend does not keep revisions.
 */
CloudFile.prototype.isRevisionHistorySupported = function()
{
	return false;
};

/**
 * Generates a PNG preview of the diagram with the editor's getThumbnail and
 * uploads it to the backend. Best-effort: failures are ignored.
 */
CloudFile.prototype.uploadThumbnail = function()
{
	if (this.ui == null || this.ui.getCurrentFile() != this || typeof this.ui.getThumbnail !== 'function')
	{
		return;
	}

	var file = this;

	try
	{
		this.ui.getThumbnail(480, function(canvas)
		{
			if (canvas == null || file.ui.getCurrentFile() != file)
			{
				return;
			}

			try
			{
				var dataUrl = canvas.toDataURL('image/png');
				var binary = atob(dataUrl.substring(dataUrl.indexOf(',') + 1));
				var bytes = new Uint8Array(binary.length);

				for (var i = 0; i < binary.length; i++)
				{
					bytes[i] = binary.charCodeAt(i);
				}

				// Server limit is 5MB per thumbnail
				if (bytes.length > 5 * 1024 * 1024)
				{
					return;
				}

				file.peer.saveThumbnail(file.getId(), bytes, function() {}, function() {});
			}
			catch (e)
			{
				// Ignore thumbnail errors
			}
		}, 0);
	}
	catch (e)
	{
		// Ignore thumbnail errors
	}
};

/**
 * Loads the latest version of the file and passes it to success.
 */
CloudFile.prototype.getLatestVersion = function(success, error)
{
	this.peer.getFile(this.getId(), success, error);
};

/**
 * Returns the metadata of the file, which acts as the descriptor.
 */
CloudFile.prototype.getDescriptor = function()
{
	return this.meta;
};

/**
 * Sets the metadata of the file.
 */
CloudFile.prototype.setDescriptor = function(desc)
{
	this.meta = desc;
};

/**
 * Returns the version of the given descriptor as the etag.
 */
CloudFile.prototype.getDescriptorEtag = function(desc)
{
	return (desc != null) ? desc.version : null;
};

/**
 * Sets the version (etag) of the given descriptor.
 */
CloudFile.prototype.setDescriptorEtag = function(desc, etag)
{
	desc.version = etag;
};

/**
 * Returns true if the given error is a conflict (HTTP 409).
 */
CloudFile.prototype.isConflict = function(err)
{
	return err != null && err.status == 409;
};

/**
 * Saves the file under its current title.
 */
CloudFile.prototype.save = function(revision, success, error, unloading, overwrite)
{
	DrawioFile.prototype.save.apply(this, [revision, mxUtils.bind(this, function()
	{
		this.saveFile(this.getTitle(), revision, success, error, unloading, overwrite);
	}), error, unloading, overwrite]);
};

/**
 * Saves the file after a conflict was resolved (overwrite true replaces the
 * stored content regardless of its version).
 */
CloudFile.prototype.saveAfterConflict = function(err, overwrite, success, error)
{
	this.save(true, success, error, null, overwrite);
};

/**
 * Saves the file with the given title.
 */
CloudFile.prototype.saveAs = function(title, success, error)
{
	this.saveFile(title, false, success, error);
};

/**
 * Renames the file to the given title.
 */
CloudFile.prototype.rename = function(title, success, error)
{
	this.saveFile(title, false, success, error);
};

/**
 * Writes the file to the backend. Passes a conflict error (status 409) to
 * error and marks the file in conflict, so the editor offers overwrite or
 * merge.
 */
CloudFile.prototype.saveFile = function(title, revision, success, error, unloading, overwrite)
{
	if (!this.isEditable())
	{
		if (success != null)
		{
			success();
		}
	}
	else if (!this.savingFile)
	{
		try
		{
			this.beginSave();

			var savedEtag = this.getCurrentEtag();
			var savedData = this.data;

			this.peer.saveFile(this, title, mxUtils.bind(this, function(meta)
			{
				this.endSave();
				this.meta = meta;

				this.fileSaved(savedData, savedEtag, mxUtils.bind(this, function()
				{
					this.contentChanged();
					this.uploadThumbnail();

					if (success != null)
					{
						success();
					}
				}), error);
			}), mxUtils.bind(this, function(err)
			{
				this.savingFile = false;

				if (this.isConflict(err))
				{
					this.setConflict();
				}

				if (error != null)
				{
					error(err);
				}
			}), overwrite);
		}
		catch (e)
		{
			this.savingFile = false;

			if (error != null)
			{
				error(e);
			}
			else
			{
				throw e;
			}
		}
	}
	else if (error != null)
	{
		error({code: App.ERROR_BUSY});
	}
};
