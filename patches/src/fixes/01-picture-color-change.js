    (typeof registerFix === "function" ? registerFix : (s => s.apply()))({
        id: "picture-color-change",
        engines: ["mv"],
        defaultEnabled: true,
        detect: () => hasPlugin("PictureColorChange"),
        apply: () => {
    // ---- PictureColorChange (MV; picture hue / tint) ---------------------------
    //   Its Sprite_Picture#updateBitmap copies every newly shown picture into a new
    //   canvas Bitmap (so the cached image is never tinted in place), even when the
    //   picture has no hue and no tint, and drops the previous copy without freeing it.
    //   With stand-up pictures changing on every line (1600x1000 = 6 MB per copy) the
    //   copies filled the renderer's memory within two minutes. Same result here: an
    //   untinted picture shows the cached bitmap itself (no copy); a tinted one gets a
    //   copy as before, and the previous copy of that sprite is freed at once.
    if (hasPlugin("PictureColorChange") && window.Sprite_Picture && Bitmap.prototype.setTint &&
            Game_Picture.prototype.rotateHue && Utils.RPGMAKER_NAME === "MV") {
        const release = b => {
            try {
                const bt = b && (b.__baseTexture || b._baseTexture);
                if (bt) {
                    const tm = window.Graphics && Graphics._renderer && Graphics._renderer.textureManager;
                    if (tm && typeof tm.destroyTexture === "function") tm.destroyTexture(bt, false);
                    if (typeof bt.destroy === "function") bt.destroy();
                    b.__baseTexture = null;
                }
                if (b.__canvas) { b.__canvas.width = 0; b.__canvas.height = 0; b.__canvas = null; b.__context = null; }
            } catch (e) { /* not used any more anyway */ }
        };
        const dropCopy = sp => { if (sp._pmzCopy) { const c = sp._pmzCopy; sp._pmzCopy = null; if (sp.bitmap !== c) release(c); } };
        const scaleOf = src => {
            if (src && typeof src._pmzScale === "number" && src._pmzScale > 0 && src._pmzScale < 1) return src._pmzScale;
            const r = window.Graphics && Graphics._renderer && Graphics._renderer.resolution;
            return (typeof r === "number" && r > 0 && r < 0.99) ? r : 1;
        };
        Sprite_Picture.prototype.updateBitmap = function() {
            const picture = this.picture();
            const isPictureChanged = picture && picture.name() !== this._pictureName;
            // MV core
            if (picture) {
                const pictureName = picture.name();
                if (this._pictureName !== pictureName) {
                    this._pictureName = pictureName;
                    this.defaultBitmap = null;
                    this.loadBitmap();
                    dropCopy(this);
                }
                this.visible = true;
            } else {
                this._pictureName = "";
                this.defaultBitmap = null;
                this.bitmap = null;
                this.visible = false;
            }
            if (!picture) {
                this.__hue = 0;
                this.__tint = 0xFFFFFF;
                this.tint = 0xFFFFFF;
                this.defaultBitmap = null;
                dropCopy(this);
                return;
            }
            const isHueChanged = picture.hue != this.__hue;
            const isTintChanged = picture.tint != this.__tint;
            if (isHueChanged || isTintChanged || isPictureChanged) {
                this.__hue = picture.hue;
                this.__tint = picture.tint;
                const reqToken = (this._pmzColorReq = (this._pmzColorReq || 0) + 1);
                this.bitmap.addLoadListener(() => {
                    if (this._pmzColorReq !== reqToken) return;
                    if (isPictureChanged) this.defaultBitmap = this.bitmap;
                    const src = this.defaultBitmap;
                    if (!src) return;
                    const hue = this.__hue || 0;
                    const tint = this.__tint === undefined ? 0xFFFFFF : this.__tint;
                    const old = this._pmzCopy;
                    // setTint() in PictureColorChange.js is pure RGB multiplication, equivalent to PIXI Sprite.tint.
                    // Reuse src directly with GPU Sprite.tint whenever hue === 0 (0 extra Canvas, 0 getImageData).
                    if (hue === 0) {
                        this.bitmap = src;
                        this.tint = tint;
                        this._pmzCopy = null;
                        if (old && old !== src) release(old);
                        return;
                    }
                    // When rotateHue !== 0, clone at physical scale (e.g. 0.64 -> 1024x640) and preserve logical dims.
                    const k = scaleOf(src);
                    const lw = src.width | 0, lh = src.height | 0;
                    const sw = Math.max(1, Math.round(lw * k)), sh = Math.max(1, Math.round(lh * k));
                    const bitmap = new Bitmap(sw, sh);
                    bitmap.smooth = true;
                    const sImg = (src._pmzScale && src._image) ? src._image : null;
                    if (sImg && bitmap._context) {
                        bitmap._context.drawImage(sImg, 0, 0, sw, sh);
                        if (bitmap._setDirty) bitmap._setDirty();
                    } else {
                        bitmap.blt(src, 0, 0, lw, lh, 0, 0, sw, sh);
                    }
                    if (k < 1 && sw < lw && sh < lh) {
                        const actualScale = sw / lw;
                        bitmap._pmzScale = actualScale;
                        bitmap._pmzW = lw;
                        bitmap._pmzH = lh;
                        const bt = bitmap.__baseTexture || bitmap._baseTexture;
                        if (bt) {
                            bt.resolution = actualScale;
                            bt.realWidth = sw; bt.realHeight = sh;
                            bt.width = lw; bt.height = lh;
                            const _dims = bt._updateDimensions;
                            if (_dims) bt._updateDimensions = function() { _dims.apply(this, arguments); this.width = lw; this.height = lh; };
                        }
                    }
                    this.bitmap = bitmap;
                    this.tint = tint;
                    this._pmzCopy = bitmap;
                    bitmap.rotateHue(hue);
                    if (old && old !== bitmap) release(old);
                });
            }
        };
    }
        },
    });
