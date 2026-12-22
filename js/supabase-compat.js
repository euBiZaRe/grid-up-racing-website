/**
 * GRiD UP Supabase Compatibility Layer (js/supabase-compat.js)
 * Drop-in Firebase v8 compat shim backed by Supabase (Auth, Postgres, Realtime, Storage).
 * Preserves existing website page logic while routing all data & auth to Supabase.
 */
(function (global) {
    'use strict';

    var SUPABASE_URL = 'https://mwkpstkxljrezoyqqyjs.supabase.co';
    var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im13a3BzdGt4bGpyZXpveXFxeWpzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1MDg5NTAsImV4cCI6MjExMzA4NDk1MH0.g2TzL_SqIDZfshtt8DwnWMLQ5aomCT9xhVNa33pcMa8';

    if (!global.supabase || typeof global.supabase.createClient !== 'function') {
        console.error('[SupabaseCompat] @supabase/supabase-js SDK not loaded before js/supabase-compat.js');
        return;
    }

    var sb = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        },
        realtime: {
            params: { eventsPerSecond: 20 }
        }
    });

    global.supabaseClient = sb;
    global.GRIDUP_SUPABASE_URL = SUPABASE_URL;
    global.GRIDUP_SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;

    // -------------------------------------------------------------------------
    // Helpers: IDs, Timestamps, FieldValue sentinels, Dot-path merging
    // -------------------------------------------------------------------------
    function randomId(len) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        var out = '';
        for (var i = 0; i < (len || 20); i++) {
            out += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return out;
    }

    function Timestamp(seconds, nanoseconds) {
        this.seconds = seconds || 0;
        this.nanoseconds = nanoseconds || 0;
    }
    Timestamp.prototype.toDate = function () {
        return new Date(this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6));
    };
    Timestamp.prototype.toMillis = function () {
        return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
    };
    Timestamp.prototype.valueOf = function () {
        return this.toMillis();
    };
    Timestamp.fromDate = function (date) {
        var ms = date instanceof Date ? date.getTime() : Date.now();
        return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6);
    };
    Timestamp.now = function () {
        return Timestamp.fromDate(new Date());
    };

    function hydrateValue(val) {
        if (val === null || val === undefined) return val;
        if (Array.isArray(val)) return val.map(hydrateValue);
        if (typeof val === 'object') {
            if (val.__type === 'timestamp' && val.iso) {
                var d = new Date(val.iso);
                return Timestamp.fromDate(isNaN(d.getTime()) ? new Date() : d);
            }
            if (val.type === 'firestore/timestamp/1.0' && typeof val.seconds === 'number') {
                return new Timestamp(val.seconds, val.nanoseconds || 0);
            }
            var out = {};
            Object.keys(val).forEach(function (k) {
                out[k] = hydrateValue(val[k]);
            });
            return out;
        }
        return val;
    }

    function serializeValue(val, existingVal) {
        if (val === undefined) return undefined;
        if (val === null) return null;
        if (val instanceof Date) {
            return { __type: 'timestamp', iso: val.toISOString() };
        }
        if (val instanceof Timestamp) {
            return { __type: 'timestamp', iso: val.toDate().toISOString() };
        }
        if (typeof val === 'object' && val.__fv) {
            if (val.__fv === 'serverTimestamp') {
                return { __type: 'timestamp', iso: new Date().toISOString() };
            }
            if (val.__fv === 'arrayUnion') {
                var base = Array.isArray(existingVal) ? existingVal.slice() : [];
                (val.items || []).forEach(function (item) {
                    var s = serializeValue(item);
                    var key = JSON.stringify(s);
                    if (!base.some(function (x) { return JSON.stringify(x) === key; })) {
                        base.push(s);
                    }
                });
                return base;
            }
            if (val.__fv === 'arrayRemove') {
                var curr = Array.isArray(existingVal) ? existingVal.slice() : [];
                var remKeys = (val.items || []).map(function (i) { return JSON.stringify(serializeValue(i)); });
                return curr.filter(function (x) { return remKeys.indexOf(JSON.stringify(x)) === -1; });
            }
            if (val.__fv === 'increment') {
                return (typeof existingVal === 'number' ? existingVal : 0) + (val.n || 0);
            }
            if (val.__fv === 'delete') {
                return undefined;
            }
        }
        if (Array.isArray(val)) {
            return val.map(function (item) { return serializeValue(item); });
        }
        if (typeof val === 'object') {
            var out = {};
            Object.keys(val).forEach(function (k) {
                var sv = serializeValue(val[k], existingVal && typeof existingVal === 'object' ? existingVal[k] : undefined);
                if (sv !== undefined) out[k] = sv;
            });
            return out;
        }
        return val;
    }

    function applyPatch(target, patch) {
        var result = target && typeof target === 'object' ? JSON.parse(JSON.stringify(target)) : {};
        Object.keys(patch).forEach(function (key) {
            var rawVal = patch[key];
            if (key.indexOf('.') !== -1) {
                var parts = key.split('.');
                var cur = result;
                for (var i = 0; i < parts.length - 1; i++) {
                    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
                    cur = cur[parts[i]];
                }
                var last = parts[parts.length - 1];
                var sv = serializeValue(rawVal, cur[last]);
                if (sv === undefined) delete cur[last];
                else cur[last] = sv;
            } else {
                var svTop = serializeValue(rawVal, result[key]);
                if (svTop === undefined) delete result[key];
                else result[key] = svTop;
            }
        });
        return result;
    }

    function getFieldByPath(obj, path) {
        if (!obj || !path) return undefined;
        if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
        var parts = path.split('.');
        var cur = obj;
        for (var i = 0; i < parts.length; i++) {
            if (cur === null || cur === undefined) return undefined;
            cur = cur[parts[i]];
        }
        return cur;
    }

    function toComparable(val) {
        if (val instanceof Timestamp) return val.toMillis();
        if (val instanceof Date) return val.getTime();
        if (val && typeof val === 'object' && val.__type === 'timestamp' && val.iso) {
            return new Date(val.iso).getTime();
        }
        if (val && typeof val === 'object' && val.type === 'firestore/timestamp/1.0') {
            return (val.seconds || 0) * 1000;
        }
        return val;
    }

    function matchesFilter(docData, docId, f) {
        var left = (f.field === '__name__') ? docId : getFieldByPath(docData, f.field);
        var l = toComparable(left);
        var r = toComparable(f.value);
        switch (f.op) {
            case '==': return l === r;
            case '!=': return l !== r;
            case '<': return l !== undefined && l !== null && l < r;
            case '<=': return l !== undefined && l !== null && l <= r;
            case '>': return l !== undefined && l !== null && l > r;
            case '>=': return l !== undefined && l !== null && l >= r;
            case 'in': return Array.isArray(f.value) && f.value.map(toComparable).indexOf(l) !== -1;
            case 'not-in': return Array.isArray(f.value) && f.value.map(toComparable).indexOf(l) === -1;
            case 'array-contains': return Array.isArray(left) && left.map(toComparable).indexOf(r) !== -1;
            case 'array-contains-any': return Array.isArray(left) && Array.isArray(f.value) && f.value.some(function (v) { return left.map(toComparable).indexOf(toComparable(v)) !== -1; });
            default: return true;
        }
    }

    // -------------------------------------------------------------------------
    // Auth Compatibility Layer
    // -------------------------------------------------------------------------
    var currentSession = null;
    var currentUserObj = null;
    var authListeners = [];
    var authInitialized = false;
    var authReadyPromise = null;

    function mapSupabaseUser(session) {
        if (!session || !session.user) return null;
        var u = session.user;
        var meta = u.user_metadata || {};
        var appMeta = u.app_metadata || {};
        var discordId = meta.provider_id || meta.sub || '';
        var displayName = meta.full_name || meta.name || meta.custom_claims?.global_name || meta.user_name || (u.email ? u.email.split('@')[0] : 'Driver');
        var photoURL = meta.avatar_url || meta.picture || '';
        return {
            uid: u.id,
            email: u.email || null,
            displayName: displayName,
            photoURL: photoURL,
            emailVerified: !!u.email_confirmed_at,
            isAnonymous: false,
            metadata: {
                creationTime: u.created_at,
                lastSignInTime: u.last_sign_in_at
            },
            providerData: [{
                providerId: appMeta.provider === 'discord' ? 'oidc.discord' : (appMeta.provider || 'discord'),
                uid: discordId,
                displayName: displayName,
                email: u.email || null,
                photoURL: photoURL
            }],
            getIdToken: function () {
                return sb.auth.getSession().then(function (res) {
                    return res && res.data && res.data.session ? res.data.session.access_token : (session.access_token || '');
                });
            },
            getIdTokenResult: function () {
                return sb.auth.getSession().then(function (res) {
                    var s = res && res.data ? res.data.session : session;
                    var m = (s && s.user && s.user.user_metadata) || meta || {};
                    return {
                        token: s ? s.access_token : '',
                        claims: {
                            preferred_username: m.full_name || m.user_name || m.name || '',
                            username: m.user_name || m.name || '',
                            name: m.full_name || m.name || ''
                        }
                    };
                });
            },
            updateProfile: function (opts) {
                if (!opts) return Promise.resolve();
                return sb.auth.updateUser({
                    data: {
                        full_name: opts.displayName || displayName,
                        avatar_url: opts.photoURL || photoURL
                    }
                }).then(function (res) {
                    if (res.error) throw res.error;
                    if (currentUserObj && opts.displayName) currentUserObj.displayName = opts.displayName;
                    if (currentUserObj && opts.photoURL) currentUserObj.photoURL = opts.photoURL;
                });
            },
            reload: function () {
                return sb.auth.getUser();
            }
        };
    }

    function initAuth() {
        if (authReadyPromise) return authReadyPromise;
        authReadyPromise = sb.auth.getSession().then(function (res) {
            currentSession = res && res.data ? res.data.session : null;
            currentUserObj = mapSupabaseUser(currentSession);
            authInitialized = true;
            return currentUserObj;
        }).catch(function (err) {
            console.warn('[SupabaseCompat] getSession error:', err);
            authInitialized = true;
            return null;
        });

        sb.auth.onAuthStateChange(function (event, session) {
            currentSession = session || null;
            var nextUser = mapSupabaseUser(currentSession);
            var prevUid = currentUserObj ? currentUserObj.uid : null;
            var nextUid = nextUser ? nextUser.uid : null;
            currentUserObj = nextUser;
            if (authInitialized || event === 'SIGNED_IN' || event === 'SIGNED_OUT' || prevUid !== nextUid) {
                authListeners.slice().forEach(function (cb) {
                    try { cb(currentUserObj); } catch (e) { console.error('[SupabaseCompat] auth listener error:', e); }
                });
            }
        });

        return authReadyPromise;
    }

    function createAuthCompat() {
        initAuth();
        return {
            get currentUser() { return currentUserObj; },
            onAuthStateChanged: function (cb, errCb) {
                if (typeof cb !== 'function') return function () {};
                authListeners.push(cb);
                initAuth().then(function (u) {
                    try { cb(u); } catch (e) { if (errCb) errCb(e); }
                });
                return function () {
                    authListeners = authListeners.filter(function (fn) { return fn !== cb; });
                };
            },
            signInWithPopup: function () {
                return sb.auth.signInWithOAuth({
                    provider: 'discord',
                    options: { redirectTo: global.location.href.split('#')[0] }
                }).then(function (res) {
                    if (res.error) throw res.error;
                    return { user: currentUserObj };
                });
            },
            signInWithRedirect: function () {
                return sb.auth.signInWithOAuth({
                    provider: 'discord',
                    options: { redirectTo: global.location.href.split('#')[0] }
                }).then(function (res) {
                    if (res.error) throw res.error;
                });
            },
            getRedirectResult: function () {
                return initAuth().then(function (u) {
                    return { user: u };
                });
            },
            signOut: function () {
                return sb.auth.signOut().then(function (res) {
                    if (res.error) throw res.error;
                    currentUserObj = null;
                });
            },
            setPersistence: function () {
                return Promise.resolve();
            }
        };
    }

    function OAuthProviderCompat(providerId) {
        this.providerId = providerId || 'discord';
        this.scopes = [];
    }
    OAuthProviderCompat.prototype.addScope = function (s) {
        this.scopes.push(s);
    };
    OAuthProviderCompat.prototype.setCustomParameters = function () {};

    // -------------------------------------------------------------------------
    // Firestore Compatibility Layer
    // -------------------------------------------------------------------------
    var TOP_LEVEL_TABLES = {
        users: true,
        settings: true,
        events: true,
        race_results: true,
        event_results: true,
        drivers: true,
        reports: true,
        m2rc_schedule: true,
        m2rc_results: true,
        m2rc_stewarding: true,
        race_lineups: true,
        leagues: true,
        meta_teams: true,
        claims: true,
        applications: true,
        suggestions: true,
        event_availability: true,
        m2rc_registrations: true,
        race_logs: true,
        driver_registry: true,
        setups: true,
        setup_jobs: true
    };

    function rowToDocData(tableName, row) {
        if (!row) return {};
        var base = (row.data && typeof row.data === 'object') ? hydrateValue(row.data) : {};
        if (tableName === 'users') {
            if (row.uid && !base.uid) base.uid = row.uid;
            if (row.discord_id && !base.discordId) base.discordId = row.discord_id;
            if (row.role && !base.role) base.role = row.role;
            if (row.name && !base.name) base.name = row.name;
            if (row.avatar_url && !base.avatarUrl) base.avatarUrl = row.avatar_url;
        }
        return base;
    }

    function makeDocSnapshot(docRef, id, exists, dataObj) {
        return {
            id: id,
            exists: !!exists,
            ref: docRef,
            data: function () {
                return exists ? dataObj : undefined;
            }
        };
    }

    function makeQuerySnapshot(docRefsAndData) {
        var docs = docRefsAndData.map(function (item) {
            return makeDocSnapshot(item.ref, item.id, true, item.data);
        });
        return {
            docs: docs,
            size: docs.length,
            empty: docs.length === 0,
            forEach: function (fn) {
                docs.forEach(fn);
            }
        };
    }

    function DocRef(pathParts) {
        this.pathParts = pathParts; // e.g. ['events', 'spa-24hr'] or ['event_availability', 'spa-24hr', 'responses', 'uid']
        this.id = pathParts[pathParts.length - 1];
        this.path = pathParts.join('/');
    }

    DocRef.prototype._isTopLevel = function () {
        return this.pathParts.length === 2 && !!TOP_LEVEL_TABLES[this.pathParts[0]];
    };

    DocRef.prototype.collection = function (subName) {
        return new CollectionRef(this.pathParts.concat([subName]));
    };

    DocRef.prototype.get = function () {
        var self = this;
        if (self._isTopLevel()) {
            var tbl = self.pathParts[0];
            return sb.from(tbl).select('*').eq('id', self.id).maybeSingle().then(function (res) {
                if (res.error) throw res.error;
                if (!res.data) return makeDocSnapshot(self, self.id, false, undefined);
                return makeDocSnapshot(self, self.id, true, rowToDocData(tbl, res.data));
            });
        } else {
            var parentPath = self.pathParts.slice(0, -1).join('/');
            return sb.from('subcollection_docs').select('*').eq('parent_path', parentPath).eq('doc_id', self.id).maybeSingle().then(function (res) {
                if (res.error) throw res.error;
                if (!res.data) return makeDocSnapshot(self, self.id, false, undefined);
                return makeDocSnapshot(self, self.id, true, hydrateValue(res.data.data || {}));
            });
        }
    };

    DocRef.prototype.set = function (data, options) {
        var self = this;
        var merge = !!(options && options.merge);
        var prep = Promise.resolve({});
        if (merge) {
            prep = self.get().then(function (snap) {
                return snap.exists ? serializeValue(snap.data()) : {};
            }).catch(function () { return {}; });
        }
        return prep.then(function (existing) {
            var payload = merge ? applyPatch(existing, data) : serializeValue(data);
            if (self._isTopLevel()) {
                var tbl = self.pathParts[0];
                var row = { id: self.id, data: payload, updated_at: new Date().toISOString() };
                if (tbl === 'users') {
                    row.uid = payload.uid || self.id;
                    if (payload.discordId) row.discord_id = String(payload.discordId);
                    if (payload.role) row.role = String(payload.role);
                    if (payload.name || payload.displayName) row.name = String(payload.name || payload.displayName);
                    if (payload.avatarUrl || payload.photoURL) row.avatar_url = String(payload.avatarUrl || payload.photoURL);
                } else if (tbl === 'claims' || tbl === 'applications' || tbl === 'suggestions' || tbl === 'race_logs' || tbl === 'setups' || tbl === 'driver_registry' || tbl === 'setup_jobs') {
                    var owner = payload.uid || payload.ownerUid || payload.userId || (tbl === 'claims' ? payload.discordId : null) || (currentUserObj ? currentUserObj.uid : null);
                    if (owner) row.owner_uid = owner;
                    if (tbl === 'race_logs' && payload.teamId) row.team_id = payload.teamId;
                    if (tbl === 'driver_registry' && payload.teamId) row.team_id = payload.teamId;
                    if (tbl === 'setup_jobs' && payload.machineId) row.machine_id = payload.machineId;
                }
                return sb.from(tbl).upsert(row, { onConflict: 'id' }).then(function (res) {
                    if (res.error) throw res.error;
                });
            } else {
                var parentPath = self.pathParts.slice(0, -1).join('/');
                var rowSub = {
                    parent_path: parentPath,
                    doc_id: self.id,
                    data: payload,
                    owner_uid: payload.uid || (currentUserObj ? currentUserObj.uid : null),
                    updated_at: new Date().toISOString()
                };
                return sb.from('subcollection_docs').upsert(rowSub, { onConflict: 'parent_path,doc_id' }).then(function (res) {
                    if (res.error) throw res.error;
                });
            }
        });
    };

    DocRef.prototype.update = function (patch) {
        var self = this;
        return self.get().then(function (snap) {
            var existing = snap.exists ? serializeValue(snap.data()) : {};
            var nextData = applyPatch(existing, patch);
            return self.set(nextData, { merge: false });
        });
    };

    DocRef.prototype.delete = function () {
        var self = this;
        if (self._isTopLevel()) {
            return sb.from(self.pathParts[0]).delete().eq('id', self.id).then(function (res) {
                if (res.error) throw res.error;
            });
        } else {
            var parentPath = self.pathParts.slice(0, -1).join('/');
            return sb.from('subcollection_docs').delete().eq('parent_path', parentPath).eq('doc_id', self.id).then(function (res) {
                if (res.error) throw res.error;
            });
        }
    };

    DocRef.prototype.onSnapshot = function (cb, errCb) {
        var self = this;
        var active = true;
        var emit = function () {
            self.get().then(function (snap) {
                if (active) cb(snap);
            }).catch(function (e) {
                if (active && errCb) errCb(e);
            });
        };
        emit();
        var tbl = self._isTopLevel() ? self.pathParts[0] : 'subcollection_docs';
        var filter = self._isTopLevel() ? ('id=eq.' + self.id) : ('parent_path=eq.' + self.pathParts.slice(0, -1).join('/'));
        var chan = sb.channel('doc_' + randomId(8))
            .on('postgres_changes', { event: '*', schema: 'public', table: tbl, filter: filter }, function () {
                emit();
            })
            .subscribe();
        return function () {
            active = false;
            try { sb.removeChannel(chan); } catch (_) {}
        };
    };

    function CollectionRef(pathParts, filters, orders, limitNum) {
        this.pathParts = pathParts;
        this.id = pathParts[pathParts.length - 1];
        this.path = pathParts.join('/');
        this._filters = filters || [];
        this._orders = orders || [];
        this._limit = limitNum || null;
    }

    CollectionRef.prototype._isTopLevel = function () {
        return this.pathParts.length === 1 && !!TOP_LEVEL_TABLES[this.pathParts[0]];
    };

    CollectionRef.prototype.doc = function (id) {
        return new DocRef(this.pathParts.concat([id || randomId(20)]));
    };

    CollectionRef.prototype.add = function (data) {
        var ref = this.doc();
        return ref.set(data).then(function () { return ref; });
    };

    CollectionRef.prototype.where = function (field, op, value) {
        return new CollectionRef(
            this.pathParts,
            this._filters.concat([{ field: field, op: op, value: value }]),
            this._orders,
            this._limit
        );
    };

    CollectionRef.prototype.orderBy = function (field, dir) {
        return new CollectionRef(
            this.pathParts,
            this._filters,
            this._orders.concat([{ field: field, dir: (dir || 'asc').toLowerCase() }]),
            this._limit
        );
    };

    CollectionRef.prototype.limit = function (n) {
        return new CollectionRef(this.pathParts, this._filters, this._orders, n);
    };

    CollectionRef.prototype.get = function () {
        var self = this;
        var queryPromise;
        if (self._isTopLevel()) {
            var tbl = self.pathParts[0];
            queryPromise = sb.from(tbl).select('*').then(function (res) {
                if (res.error) throw res.error;
                return (res.data || []).map(function (row) {
                    return { id: row.id, data: rowToDocData(tbl, row) };
                });
            });
        } else {
            var parentPath = self.pathParts.join('/');
            queryPromise = sb.from('subcollection_docs').select('*').eq('parent_path', parentPath).then(function (res) {
                if (res.error) throw res.error;
                return (res.data || []).map(function (row) {
                    return { id: row.doc_id, data: hydrateValue(row.data || {}) };
                });
            });
        }

        return queryPromise.then(function (rows) {
            var filtered = rows.filter(function (r) {
                return self._filters.every(function (f) { return matchesFilter(r.data, r.id, f); });
            });
            if (self._orders.length > 0) {
                filtered.sort(function (a, b) {
                    for (var i = 0; i < self._orders.length; i++) {
                        var o = self._orders[i];
                        var av = toComparable(o.field === '__name__' ? a.id : getFieldByPath(a.data, o.field));
                        var bv = toComparable(o.field === '__name__' ? b.id : getFieldByPath(b.data, o.field));
                        if (av === bv) continue;
                        if (av === undefined || av === null) return o.dir === 'desc' ? 1 : -1;
                        if (bv === undefined || bv === null) return o.dir === 'desc' ? -1 : 1;
                        var cmp = av < bv ? -1 : 1;
                        return o.dir === 'desc' ? -cmp : cmp;
                    }
                    return 0;
                });
            }
            if (self._limit && self._limit > 0) {
                filtered = filtered.slice(0, self._limit);
            }
            return makeQuerySnapshot(filtered.map(function (r) {
                return { id: r.id, data: r.data, ref: new DocRef(self.pathParts.concat([r.id])) };
            }));
        });
    };

    CollectionRef.prototype.onSnapshot = function (cb, errCb) {
        var self = this;
        var active = true;
        var emit = function () {
            self.get().then(function (snap) {
                if (active) cb(snap);
            }).catch(function (e) {
                if (active && errCb) errCb(e);
            });
        };
        emit();
        var tbl = self._isTopLevel() ? self.pathParts[0] : 'subcollection_docs';
        var opts = { event: '*', schema: 'public', table: tbl };
        if (!self._isTopLevel()) opts.filter = 'parent_path=eq.' + self.pathParts.join('/');
        var chan = sb.channel('col_' + randomId(8))
            .on('postgres_changes', opts, function () { emit(); })
            .subscribe();
        return function () {
            active = false;
            try { sb.removeChannel(chan); } catch (_) {}
        };
    };

    function createFirestoreCompat() {
        return {
            collection: function (name) {
                return new CollectionRef(name.split('/').filter(Boolean));
            },
            doc: function (path) {
                return new DocRef(path.split('/').filter(Boolean));
            },
            batch: function () {
                var ops = [];
                return {
                    set: function (ref, data, opts) { ops.push(function () { return ref.set(data, opts); }); return this; },
                    update: function (ref, data) { ops.push(function () { return ref.update(data); }); return this; },
                    delete: function (ref) { ops.push(function () { return ref.delete(); }); return this; },
                    commit: function () {
                        return ops.reduce(function (p, fn) { return p.then(fn); }, Promise.resolve());
                    }
                };
            },
            runTransaction: function (fn) {
                var tx = {
                    get: function (ref) { return ref.get(); },
                    set: function (ref, d, o) { return ref.set(d, o); },
                    update: function (ref, d) { return ref.update(d); },
                    delete: function (ref) { return ref.delete(); }
                };
                return Promise.resolve(fn(tx));
            }
        };
    }

    // -------------------------------------------------------------------------
    // RTDB Compatibility Layer (Live Telemetry Broadcast + Postgres tables)
    // -------------------------------------------------------------------------
    function makeRtdbSnap(key, val) {
        return {
            key: key,
            val: function () { return val; },
            exists: function () { return val !== null && val !== undefined; }
        };
    }

    function RtdbRef(path) {
        this.path = (path || '').replace(/^\/+|\/+$/g, '');
        var parts = this.path.split('/').filter(Boolean);
        this.key = parts.length ? parts[parts.length - 1] : null;
        this._parts = parts;
    }

    RtdbRef.prototype.child = function (sub) {
        var clean = String(sub || '').replace(/^\/+|\/+$/g, '');
        return new RtdbRef(this.path ? (this.path + '/' + clean) : clean);
    };

    RtdbRef.prototype.onDisconnect = function () {
        return {
            remove: function () { return Promise.resolve(); },
            set: function () { return Promise.resolve(); },
            cancel: function () { return Promise.resolve(); }
        };
    };

    RtdbRef.prototype.once = function (eventType, cb) {
        var self = this;
        var p = self._readValue().then(function (val) {
            var snap = makeRtdbSnap(self.key, val);
            if (typeof cb === 'function') cb(snap);
            return snap;
        });
        return p;
    };

    RtdbRef.prototype._readValue = function () {
        var parts = this._parts;
        if (this.path === '.info/serverTimeOffset') {
            return Promise.resolve(0);
        }
        // teams/meta_teams or teams/meta_teams/{id}
        if (parts[0] === 'teams' && parts[1] === 'meta_teams') {
            if (parts.length === 2) {
                return sb.from('meta_teams').select('*').then(function (res) {
                    if (res.error) throw res.error;
                    var out = {};
                    (res.data || []).forEach(function (r) { out[r.id] = r.data; });
                    return out;
                });
            } else {
                return sb.from('meta_teams').select('*').eq('id', parts[2]).maybeSingle().then(function (res) {
                    if (res.error) throw res.error;
                    return res.data ? res.data.data : null;
                });
            }
        }
        // driver_registry or driver_registry/{mid}
        if (parts[0] === 'driver_registry') {
            if (parts.length === 1) {
                return sb.from('driver_registry').select('*').then(function (res) {
                    if (res.error) throw res.error;
                    var out = {};
                    (res.data || []).forEach(function (r) { out[r.id] = r.data; });
                    return out;
                });
            } else {
                return sb.from('driver_registry').select('*').eq('id', parts[1]).maybeSingle().then(function (res) {
                    if (res.error) throw res.error;
                    return res.data ? res.data.data : null;
                });
            }
        }
        // setup_jobs/{mid} or setup_jobs/{mid}/{jobId}
        if (parts[0] === 'setup_jobs') {
            if (parts.length === 2) {
                return sb.from('setup_jobs').select('*').eq('machine_id', parts[1]).then(function (res) {
                    if (res.error) throw res.error;
                    var out = {};
                    (res.data || []).forEach(function (r) { out[r.id] = r.data; });
                    return out;
                });
            } else if (parts.length >= 3) {
                return sb.from('setup_jobs').select('*').eq('id', parts[2]).maybeSingle().then(function (res) {
                    if (res.error) throw res.error;
                    return res.data ? res.data.data : null;
                });
            }
        }
        // teams/{teamId}/streams or teams/{teamId}/streams/{streamKey}
        if (parts[0] === 'teams' && parts[2] === 'streams') {
            var teamId = parts[1];
            if (parts.length === 3) {
                return sb.from('live_streams').select('*').eq('team_id', teamId).then(function (res) {
                    if (res.error) throw res.error;
                    var out = {};
                    (res.data || []).forEach(function (r) {
                        var d = r.data || r.payload || {};
                        out[r.stream_key] = d;
                    });
                    return out;
                });
            } else {
                return sb.from('live_streams').select('*').eq('team_id', teamId).eq('stream_key', parts[3]).maybeSingle().then(function (res) {
                    if (res.error) throw res.error;
                    return res.data ? (res.data.data || res.data.payload) : null;
                });
            }
        }
        // Generic RTDB fallback in subcollection_docs under parent_path = 'rtdb/<parent>'
        var parentPath = 'rtdb/' + (parts.length > 1 ? parts.slice(0, -1).join('/') : '');
        var docId = parts[parts.length - 1] || 'root';
        return sb.from('subcollection_docs').select('*').eq('parent_path', parentPath).eq('doc_id', docId).maybeSingle().then(function (res) {
            if (res.error) throw res.error;
            return res.data ? res.data.data : null;
        });
    };

    RtdbRef.prototype.set = function (val) {
        var parts = this._parts;
        if (parts[0] === 'teams' && parts[1] === 'meta_teams' && parts[2]) {
            if (val === null) return sb.from('meta_teams').delete().eq('id', parts[2]);
            return sb.from('meta_teams').upsert({ id: parts[2], data: val, updated_at: new Date().toISOString() }, { onConflict: 'id' });
        }
        if (parts[0] === 'driver_registry' && parts[1]) {
            if (val === null) return sb.from('driver_registry').delete().eq('id', parts[1]);
            return sb.from('driver_registry').upsert({
                id: parts[1],
                data: val,
                owner_uid: val.ownerUid || (currentUserObj ? currentUserObj.uid : null),
                updated_at: new Date().toISOString()
            }, { onConflict: 'id' });
        }
        if (parts[0] === 'setup_jobs' && parts[1] && parts[2]) {
            if (val === null) return sb.from('setup_jobs').delete().eq('id', parts[2]);
            return sb.from('setup_jobs').upsert({
                id: parts[2],
                machine_id: parts[1],
                data: val,
                owner_uid: val.requestedByUid || (currentUserObj ? currentUserObj.uid : null),
                updated_at: new Date().toISOString()
            }, { onConflict: 'id' });
        }
        if (parts[0] === 'teams' && parts[2] === 'streams' && parts[3]) {
            var teamId = parts[1];
            var streamKey = parts[3];
            var streamPath = 'teams/' + teamId + '/streams/' + streamKey;
            if (val === null) {
                return sb.from('live_streams').delete().eq('path', streamPath);
            }
            return sb.from('live_streams').upsert({
                path: streamPath,
                team_id: teamId,
                stream_key: streamKey,
                owner_uid: val.ownerUid || (currentUserObj ? currentUserObj.uid : null),
                data: val,
                updated_at: new Date().toISOString()
            }, { onConflict: 'path' });
        }
        var parentPath = 'rtdb/' + (parts.length > 1 ? parts.slice(0, -1).join('/') : '');
        var docId = parts[parts.length - 1] || 'root';
        if (val === null) {
            return sb.from('subcollection_docs').delete().eq('parent_path', parentPath).eq('doc_id', docId);
        }
        return sb.from('subcollection_docs').upsert({
            parent_path: parentPath,
            doc_id: docId,
            data: val,
            owner_uid: currentUserObj ? currentUserObj.uid : null,
            updated_at: new Date().toISOString()
        }, { onConflict: 'parent_path,doc_id' });
    };

    RtdbRef.prototype.update = function (patch) {
        var self = this;
        return self._readValue().then(function (curr) {
            var next = Object.assign({}, curr && typeof curr === 'object' ? curr : {}, patch);
            return self.set(next);
        });
    };

    RtdbRef.prototype.remove = function () {
        return this.set(null);
    };

    RtdbRef.prototype.push = function (val) {
        var childRef = this.child(randomId(20));
        if (val !== undefined) {
            var p = childRef.set(val);
            childRef.then = p.then.bind(p);
            childRef.catch = p.catch.bind(p);
        }
        return childRef;
    };

    RtdbRef.prototype.on = function (eventType, cb) {
        var self = this;
        var active = true;
        var parts = self._parts;

        if (self.path === '.info/serverTimeOffset') {
            setTimeout(function () { if (active) cb(makeRtdbSnap('serverTimeOffset', 0)); }, 0);
            return cb;
        }

        // Special high-frequency 10Hz handler for live telemetry streams
        if (parts[0] === 'teams' && parts[2] === 'streams' && parts.length === 3) {
            var teamId = parts[1];
            var streamCache = {};
            var emitCache = function () {
                if (active) cb(makeRtdbSnap('streams', Object.assign({}, streamCache)));
            };

            self._readValue().then(function (initial) {
                streamCache = initial || {};
                emitCache();
            }).catch(function () { emitCache(); });

            var chan = sb.channel('telemetry:' + teamId)
                .on('broadcast', { event: 'telemetry_tick' }, function (msg) {
                    if (!active || !msg || !msg.payload) return;
                    var p = msg.payload;
                    var skey = p.streamKey || p.stream_key || p.driverKey || 'default';
                    streamCache[skey] = p.data || p;
                    emitCache();
                })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'live_streams', filter: 'team_id=eq.' + teamId }, function (ev) {
                    if (!active) return;
                    if (ev.eventType === 'DELETE' && ev.old && ev.old.stream_key) {
                        delete streamCache[ev.old.stream_key];
                        emitCache();
                    } else if (ev.new && ev.new.stream_key) {
                        streamCache[ev.new.stream_key] = ev.new.data || ev.new.payload || {};
                        emitCache();
                    }
                })
                .subscribe();

            cb.__sbUnsub = function () {
                active = false;
                try { sb.removeChannel(chan); } catch (_) {}
            };
            return cb;
        }

        // Standard RTDB table listener
        var emitVal = function () {
            self._readValue().then(function (val) {
                if (active) cb(makeRtdbSnap(self.key, val));
            }).catch(function () {});
        };
        emitVal();

        var tbl = 'subcollection_docs';
        if (parts[0] === 'teams' && parts[1] === 'meta_teams') tbl = 'meta_teams';
        else if (parts[0] === 'driver_registry') tbl = 'driver_registry';
        else if (parts[0] === 'setup_jobs') tbl = 'setup_jobs';

        var rtdbChan = sb.channel('rtdb_' + randomId(8))
            .on('postgres_changes', { event: '*', schema: 'public', table: tbl }, function () {
                emitVal();
            })
            .subscribe();

        cb.__sbUnsub = function () {
            active = false;
            try { sb.removeChannel(rtdbChan); } catch (_) {}
        };
        return cb;
    };

    RtdbRef.prototype.off = function (eventType, cb) {
        if (cb && typeof cb.__sbUnsub === 'function') {
            cb.__sbUnsub();
        }
    };

    function createDatabaseCompat() {
        return {
            ref: function (path) {
                return new RtdbRef(path);
            }
        };
    }

    // -------------------------------------------------------------------------
    // Storage Compatibility Layer (Supabase Storage 'setups' bucket)
    // -------------------------------------------------------------------------
    function StorageRef(path) {
        this.fullPath = (path || '').replace(/^\/+/, '');
    }
    StorageRef.prototype.put = function (file) {
        var self = this;
        return sb.storage.from('setups').upload(self.fullPath, file, { upsert: true }).then(function (res) {
            if (res.error) throw res.error;
            return { ref: self, state: 'success', metadata: { fullPath: self.fullPath } };
        });
    };
    StorageRef.prototype.getDownloadURL = function () {
        var self = this;
        return sb.storage.from('setups').createSignedUrl(self.fullPath, 60 * 60 * 24 * 7).then(function (res) {
            if (!res.error && res.data && res.data.signedUrl) return res.data.signedUrl;
            var pub = sb.storage.from('setups').getPublicUrl(self.fullPath);
            return pub && pub.data ? pub.data.publicUrl : '';
        });
    };
    StorageRef.prototype.delete = function () {
        return sb.storage.from('setups').remove([this.fullPath]).then(function (res) {
            if (res.error) throw res.error;
        });
    };

    function createStorageCompat() {
        return {
            ref: function (path) {
                return new StorageRef(path);
            }
        };
    }

    // -------------------------------------------------------------------------
    // Expose window.firebase compat object
    // -------------------------------------------------------------------------
    var defaultApp = { name: '[DEFAULT]', options: { projectId: 'grid-up-supabase', apiKey: SUPABASE_ANON_KEY } };
    var authInstance = createAuthCompat();
    var dbInstance = createFirestoreCompat();
    var rtdbInstance = createDatabaseCompat();
    var storageInstance = createStorageCompat();

    var firebaseCompat = {
        apps: [defaultApp],
        initializeApp: function () { return defaultApp; },
        app: function () { return defaultApp; },
        auth: function () { return authInstance; },
        firestore: function () { return dbInstance; },
        database: function () { return rtdbInstance; },
        storage: function () { return storageInstance; }
    };

    firebaseCompat.auth.OAuthProvider = OAuthProviderCompat;
    firebaseCompat.firestore.Timestamp = Timestamp;
    firebaseCompat.firestore.FieldValue = {
        serverTimestamp: function () { return { __fv: 'serverTimestamp' }; },
        arrayUnion: function () { return { __fv: 'arrayUnion', items: Array.prototype.slice.call(arguments) }; },
        arrayRemove: function () { return { __fv: 'arrayRemove', items: Array.prototype.slice.call(arguments) }; },
        increment: function (n) { return { __fv: 'increment', n: n }; },
        delete: function () { return { __fv: 'delete' }; }
    };

    global.firebase = firebaseCompat;
    global.gridupSupabase = sb;
})(typeof window !== 'undefined' ? window : globalThis);
