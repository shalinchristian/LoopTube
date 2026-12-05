// one record per video in browser.storage.local: { loop, ab: [start, end], volume, resumeAt }.
// VIDEO_INDEX_KEY lists the saved video ids, oldest first. past MAX_SAVED_LOOPS the oldest
// video is dropped with all of its fields. reads are async, so callers wait for load(id)
// before restoring anything for that video
const videoStore = {
    records: new Map(), // id -> record, only for ids this tab has loaded
    loading: new Map(), // id -> promise
    pending: new Map(), // id -> writes from this tab not finished yet
    index: [],
    writeChain: Promise.resolve(),
    ready: null,

    key(id) {
        return VIDEO_RECORD_PREFIX + id;
    },

    // drop anything that isn't a valid field, so bad stored data can't break a restore
    clean(raw) {
        const rec = {};
        if (!raw || typeof raw !== 'object') return rec;
        if (raw.loop === true) rec.loop = true;
        const ab = raw.ab;
        if (Array.isArray(ab) && ab.length === 2 && Number.isFinite(ab[0]) && Number.isFinite(ab[1]) && ab[0] >= 0 && ab[1] > ab[0]) {
            rec.ab = [ab[0], ab[1]];
        }
        const vol = Number(raw.volume);
        if (raw.volume !== null && raw.volume !== undefined && Number.isFinite(vol) && vol > 0 && vol <= 1000) rec.volume = vol;
        const at = Number(raw.resumeAt);
        if (raw.resumeAt !== null && raw.resumeAt !== undefined && Number.isFinite(at) && at > 0) rec.resumeAt = at;
        return rec;
    },

    isEmpty(rec) {
        return !rec || Object.keys(rec).length === 0;
    },

    init() {
        if (!this.ready) {
            this.ready = this.migrate().catch(() => {}).then(() => this.loadIndex()).catch(() => {});
        }
        return this.ready;
    },

    async loadIndex() {
        const data = await storageGet({ [VIDEO_INDEX_KEY]: [] });
        const list = data[VIDEO_INDEX_KEY];
        this.index = Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id) : [];
    },

    isLoaded(id) {
        return this.records.has(id);
    },

    // sync read of a record that's already loaded, null if it isn't yet
    peek(id) {
        return this.records.get(id) || null;
    },

    load(id) {
        if (!id) return Promise.resolve({});
        if (this.records.has(id)) return Promise.resolve(this.records.get(id));
        if (this.loading.has(id)) return this.loading.get(id);
        const key = this.key(id);
        const p = this.init()
            .then(() => storageGet({ [key]: null }))
            .then((data) => data[key], () => null)
            .then((raw) => {
                this.loading.delete(id);
                // a change made in this tab while the read was in flight wins
                if (!this.records.has(id)) this.remember(id, this.clean(raw));
                return this.records.get(id);
            });
        this.loading.set(id, p);
        return p;
    },

    // keep the in-memory copy small: only recent ids stay cached
    remember(id, rec) {
        this.records.delete(id);
        this.records.set(id, rec);
        while (this.records.size > MAX_SAVED_LOOPS) {
            this.records.delete(this.records.keys().next().value);
        }
    },

    // patch some fields. null or undefined removes a field, an empty record is deleted
    update(id, patch) {
        if (!id) return Promise.resolve();
        const apply = () => {
            const next = Object.assign({}, this.records.get(id) || {});
            for (const [k, v] of Object.entries(patch)) {
                if (v === null || v === undefined || v === false) delete next[k];
                else next[k] = v;
            }
            this.remember(id, this.clean(next));
            return this.queueWrite(id);
        };
        if (this.records.has(id)) return apply();
        return this.load(id).then(apply);
    },

    // writes run one after another so two quick changes can't finish out of order.
    // each write saves whatever the record is by then, so quick changes collapse
    queueWrite(id) {
        this.pending.set(id, (this.pending.get(id) || 0) + 1);
        const done = () => {
            const n = (this.pending.get(id) || 1) - 1;
            if (n > 0) this.pending.set(id, n);
            else this.pending.delete(id);
        };
        this.writeChain = this.writeChain.then(() => this.write(id)).catch(() => {}).then(done);
        return this.writeChain;
    },

    async write(id) {
        const rec = this.records.get(id);
        const key = this.key(id);
        const had = this.index.includes(id);
        if (this.isEmpty(rec)) {
            if (!had) {
                await api.storage.local.remove(key);
                return;
            }
            this.index = this.index.filter((item) => item !== id);
            await api.storage.local.remove(key);
            await api.storage.local.set({ [VIDEO_INDEX_KEY]: this.index });
            return;
        }
        const values = { [key]: rec };
        // saving the resume time every few seconds shouldn't rewrite the whole list,
        // so the list is only written when this video isn't already the newest
        if (this.index[this.index.length - 1] !== id) {
            this.index = this.index.filter((item) => item !== id);
            this.index.push(id);
            const evicted = [];
            while (this.index.length > MAX_SAVED_LOOPS) evicted.push(this.index.shift());
            values[VIDEO_INDEX_KEY] = this.index;
            await api.storage.local.set(values);
            if (evicted.length) {
                for (const old of evicted) this.records.delete(old);
                await api.storage.local.remove(evicted.map((old) => this.key(old)));
            }
            return;
        }
        await api.storage.local.set(values);
    },

    // another tab changed a record or the list. keep our copy the same so a later
    // write from this tab doesn't put back an old value
    onStorageChange(changes) {
        if (changes[VIDEO_INDEX_KEY]) {
            const list = changes[VIDEO_INDEX_KEY].newValue;
            this.index = Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id) : [];
        }
        for (const [key, change] of Object.entries(changes)) {
            if (!key.startsWith(VIDEO_RECORD_PREFIX)) continue;
            const id = key.slice(VIDEO_RECORD_PREFIX.length);
            // our own write that's still going (or newer than this event) is the newer value
            if (this.records.has(id) && !this.pending.has(id)) this.records.set(id, this.clean(change.newValue));
        }
    },

    // one-time move from 1.4.7: loops and A-B ranges were in youtube's localStorage (one
    // copy per site, www and m), volumes in loose looptube:volume:<id> keys. the copy is
    // done per site, and the old keys are only deleted after the new records are saved
    async migrate() {
        const host = location.hostname;
        const data = await storageGet({ [MIGRATION_KEY]: {}, [VIDEO_INDEX_KEY]: [] });
        const done = data[MIGRATION_KEY] && typeof data[MIGRATION_KEY] === 'object' ? Object.assign({}, data[MIGRATION_KEY]) : {};
        const doSite = !done[host];
        const doVolume = !done.volume;
        if (!doSite && !doVolume) return;

        const found = new Map(); // id -> fields, in old list order
        const add = (id, fields) => {
            if (!id || typeof id !== 'string') return;
            found.set(id, Object.assign(found.get(id) || {}, fields));
        };
        const oldLocalKeys = [];
        let siteReadable = false;

        if (doSite) {
            try {
                const ls = globalThis.localStorage;
                const keys = [];
                for (let i = 0; i < ls.length; i++) keys.push(ls.key(i));
                const readList = (k) => {
                    try {
                        const v = JSON.parse(ls.getItem(k) || '[]');
                        return Array.isArray(v) ? v : [];
                    } catch {
                        return [];
                    }
                };
                // the old lists give the order (oldest first), keys not in a list go first
                const loopOrder = readList(LEGACY_LOOP_INDEX_KEY);
                const abOrder = readList(LEGACY_AB_INDEX_KEY);
                const loopIds = keys.filter((k) => k && k.startsWith(LEGACY_LOOP_PREFIX)).map((k) => k.slice(LEGACY_LOOP_PREFIX.length));
                const abIds = keys.filter((k) => k && k.startsWith(LEGACY_AB_PREFIX) && k !== LEGACY_AB_INDEX_KEY).map((k) => k.slice(LEGACY_AB_PREFIX.length));
                const ordered = (ids, order) => ids.filter((id) => !order.includes(id)).concat(order.filter((id) => ids.includes(id)));
                for (const id of ordered(loopIds, loopOrder)) {
                    if (ls.getItem(LEGACY_LOOP_PREFIX + id) === 'true') add(id, { loop: true });
                }
                for (const id of ordered(abIds, abOrder)) {
                    try {
                        const ab = JSON.parse(ls.getItem(LEGACY_AB_PREFIX + id));
                        if (Array.isArray(ab)) add(id, { ab });
                    } catch { /* bad old data is just dropped */ }
                }
                for (const k of keys) {
                    if (k && (k.startsWith(LEGACY_LOOP_PREFIX) || k.startsWith(LEGACY_AB_PREFIX) || k === LEGACY_LOOP_INDEX_KEY)) oldLocalKeys.push(k);
                }
                siteReadable = true;
            } catch { /* localStorage blocked, try again next time */ }
        }

        let oldVolumeKeys = [];
        if (doVolume) {
            const all = await storageGet(null);
            oldVolumeKeys = Object.keys(all || {}).filter((k) => k.startsWith(LEGACY_VOLUME_PREFIX));
            for (const k of oldVolumeKeys) add(k.slice(LEGACY_VOLUME_PREFIX.length), { volume: all[k] });
        }

        if (found.size) {
            const ids = [...found.keys()];
            const existing = await storageGet(Object.fromEntries(ids.map((id) => [this.key(id), null])));
            let index = Array.isArray(data[VIDEO_INDEX_KEY]) ? data[VIDEO_INDEX_KEY].slice() : [];
            const values = {};
            for (const id of ids) {
                // anything already saved in the new format wins over the old copy
                const rec = this.clean(Object.assign({}, this.clean(found.get(id)), this.clean(existing[this.key(id)])));
                if (this.isEmpty(rec)) continue;
                values[this.key(id)] = rec;
                if (!index.includes(id)) index.push(id);
            }
            // old entries go to the front of the list so they're evicted before newer ones
            const fresh = index.filter((id) => !(data[VIDEO_INDEX_KEY] || []).includes(id));
            index = fresh.concat(index.filter((id) => !fresh.includes(id)));
            const evicted = [];
            while (index.length > MAX_SAVED_LOOPS) evicted.push(index.shift());
            for (const id of evicted) delete values[this.key(id)];
            values[VIDEO_INDEX_KEY] = index;
            // if this throws (quota) nothing old is deleted and the migration runs again next time
            await api.storage.local.set(values);
            if (evicted.length) await api.storage.local.remove(evicted.map((id) => this.key(id)));
        }

        if (oldVolumeKeys.length) await api.storage.local.remove(oldVolumeKeys);
        if (doVolume) done.volume = true;
        if (siteReadable) {
            try {
                for (const k of oldLocalKeys) globalThis.localStorage.removeItem(k);
                globalThis.localStorage.removeItem(LEGACY_AB_INDEX_KEY);
            } catch { /* ignore */ }
            done[host] = true;
        }
        await api.storage.local.set({ [MIGRATION_KEY]: done });
    }
};
