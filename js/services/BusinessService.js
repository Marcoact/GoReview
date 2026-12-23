/**
 * @fileoverview Serviço de Gestão de Estabelecimentos e Pesquisa por NIF (js/services/BusinessService.js)
 */

import { DEFAULT_MOCK_BUSINESSES, ENV, addDaysIso } from '../config/env.js';
import { Logger } from '../core/Logger.js';
import { SupabaseClient } from '../core/SupabaseClient.js';
import { Business } from '../models/Business.js';
import { ValidatorService } from './ValidatorService.js';

/**
 * Serviço responsável pelas operações de leitura e escrita (CRUD) de estabelecimentos (`Business`).
 */
export class BusinessService {
    /** @type {SupabaseClient} */
    #supabaseClient;

    /**
     * Cache em memória para carregamento instantâneo (0ms) de estabelecimentos.
     * @type {Map<string, Business>}
     */
    static #memoryCache = new Map();

    /**
     * @param {SupabaseClient} [supabaseClientInstance=SupabaseClient.getInstance()] - Instância Singleton do SupabaseClient.
     */
    constructor(supabaseClientInstance = SupabaseClient.getInstance()) {
        this.#supabaseClient = supabaseClientInstance;
    }

    /**
     * Obtém a lista de estabelecimentos guardados localmente em Mock Mode.
     * @returns {Business[]}
     */
    #getMockStore() {
        try {
            const raw = localStorage.getItem(ENV.STORAGE_KEYS.CLIENTS);
            if (!raw) {
                localStorage.setItem(ENV.STORAGE_KEYS.CLIENTS, JSON.stringify(DEFAULT_MOCK_BUSINESSES));
                return DEFAULT_MOCK_BUSINESSES.map((row) => Business.fromDatabase(row));
            }
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed)
                ? parsed.map((row) => Business.fromDatabase(row))
                : DEFAULT_MOCK_BUSINESSES.map((row) => Business.fromDatabase(row));
        } catch (error) {
            Logger.warn('BusinessService', 'Não foi possível ler o localStorage. A usar Mock Default.', error);
            return DEFAULT_MOCK_BUSINESSES.map((row) => Business.fromDatabase(row));
        }
    }

    /**
     * Guarda a lista de estabelecimentos no armazenamento local (Mock Mode).
     * @param {Business[]} businesses - Lista de modelos Business.
     * @returns {void}
     */
    #saveMockStore(businesses) {
        try {
            const serialized = businesses.map((b) => ({
                id: b.id,
                ...b.toDatabase(),
                created_at: b.createdAt
            }));
            localStorage.setItem(ENV.STORAGE_KEYS.CLIENTS, JSON.stringify(serialized));
        } catch (error) {
            Logger.warn('BusinessService', 'Não foi possível persistir no localStorage.', error);
        }
    }

    /**
     * Procura um estabelecimento pelo seu NIF (ou Slug) com fallback automático para Mock Data.
     * @param {string} identifier - NIF (ex: "501234567") ou Slug do estabelecimento.
     * @returns {Promise<{ business: Business|null, error: string|null }>}
     */
    async getByNif(identifier) {
        const cleanId = ValidatorService.sanitizeText(identifier, 60).toLowerCase();
        Logger.info('BusinessService', `A consultar estabelecimento com identificador: "${cleanId}"`);

        if (!cleanId) {
            return { business: null, error: 'Nenhum NIF ou identificador de empresa foi indicado na URL.' };
        }

        // Bloquear caracteres especiais (proteção contra manipulação de filtros PostgREST .or())
        if (!/^[a-z0-9-]+$/.test(cleanId)) {
            Logger.warn('BusinessService', `Identificador com caracteres inválidos rejeitado: "${cleanId}"`);
            return { business: null, error: 'Identificador de estabelecimento inválido.' };
        }

        // Se for composto apenas por dígitos, validar através do ValidatorService (9 dígitos + Mod 11 / Whitelist)
        if (/^\d+$/.test(cleanId)) {
            const validation = ValidatorService.validateNif(cleanId, { allowTestNifs: true });
            if (!validation.isValid) {
                Logger.warn('BusinessService', `Validação de NIF falhou para "${cleanId}": ${validation.reason}`);
                return { business: null, error: validation.reason };
            }
        }

        // 0. Cache em memória ultrarrápido (0ms)
        if (BusinessService.#memoryCache.has(cleanId)) {
            const cached = BusinessService.#memoryCache.get(cleanId);
            if (cached && cached.isActive && !cached.isBlockedForNonPayment()) {
                return { business: cached, error: null };
            }
        }

        // 1. Modo Mock direto ou Circuit Breaker offline (0ms)
        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            const res = this.#findInMockByIdentifier(cleanId);
            if (res.business) {
                BusinessService.#memoryCache.set(cleanId, res.business);
            }
            return res;
        }

        // 2. Modo Produção (Supabase) com proteção de timeout e fallback automático
        try {
            const db = this.#supabaseClient.getClient();
            const queryPromise = db
                .from('clients')
                .select('*')
                .or(`nif.eq.${cleanId},slug.eq.${cleanId}`)
                .maybeSingle();

            const { data, error } = await this.#supabaseClient.executeWithTimeout(queryPromise, 2000);

            if (error) {
                Logger.warn('BusinessService', 'Supabase indisponível ou com timeout. A ativar fallback Mock Data imediato.', error);
                return this.#findInMockByIdentifier(cleanId);
            }

            if (!data) {
                // Fallback para Mock Data caso o utilizador esteja a testar um NIF de demonstração (ex: 501234567)
                const mockFallback = this.#findInMockByIdentifier(cleanId);
                if (mockFallback.business) {
                    Logger.info('BusinessService', `NIF "${cleanId}" carregado via Fallback de Demonstração.`);
                    return mockFallback;
                }
                return { business: null, error: `Não foi encontrado nenhum estabelecimento registado com o NIF "${cleanId}".` };
            }

            const business = Business.fromDatabase(data);
            if (!business.isActive || business.status === 'inactive') {
                return {
                    business: null,
                    error: `O estabelecimento "${business.name}" encontra-se atualmente inativo.`
                };
            }
            if (business.isBlockedForNonPayment()) {
                return {
                    business: null,
                    error: `O serviço do estabelecimento "${business.name}" encontra-se temporariamente suspenso. Por favor, contacte a gerência.`
                };
            }

            // Armazenar em cache de memória para navegações subsequentes instantâneas
            BusinessService.#memoryCache.set(cleanId, business);
            if (business.nif) BusinessService.#memoryCache.set(business.nif.toLowerCase(), business);
            if (business.slug) BusinessService.#memoryCache.set(business.slug.toLowerCase(), business);

            Logger.info('BusinessService', 'Estabelecimento carregado do Supabase com sucesso.', business);
            return { business, error: null };
        } catch (unexpectedError) {
            Logger.warn('BusinessService', 'Exceção/Timeout em getByNif. A ativar fallback instantâneo.', unexpectedError);
            return this.#findInMockByIdentifier(cleanId);
        }
    }

    /**
     * Procura um estabelecimento na lista Mock local.
     * @param {string} cleanId - NIF ou Slug normalizado.
     * @returns {{ business: Business|null, error: string|null }}
     */
    #findInMockByIdentifier(cleanId) {
        const list = this.#getMockStore();
        const found = list.find(
            (b) => b.nif.toLowerCase() === cleanId || b.slug.toLowerCase() === cleanId || b.id === cleanId
        );

        if (!found) {
            return { business: null, error: `Estabelecimento com NIF "${cleanId}" não encontrado.` };
        }

        if (!found.isActive || found.status === 'inactive') {
            return { business: null, error: `O estabelecimento "${found.name}" encontra-se atualmente inativo.` };
        }
        if (found.isBlockedForNonPayment()) {
            return {
                business: null,
                error: `O serviço do estabelecimento "${found.name}" encontra-se temporariamente suspenso. Por favor, contacte a gerência.`
            };
        }

        return { business: found, error: null };
    }

    /**
     * Lista todos os estabelecimentos registados (para o Portal Admin ou Diretório de Teste).
     * @param {Object} [options] - Opções de filtragem.
     * @param {boolean} [options.onlyActive=false] - Se `true`, devolve apenas estabelecimentos operacionais (`active` ou `trial`).
     * @returns {Promise<{ businesses: Business[], error: string|null }>}
     */
    async getAll({ onlyActive = false } = {}) {
        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            const all = this.#getMockStore();
            const filtered = onlyActive ? all.filter((b) => b.isActive) : all;
            return { businesses: filtered, error: null };
        }

        try {
            const db = this.#supabaseClient.getClient();
            let query = db
                .from('clients')
                .select('*')
                .order('created_at', { ascending: false });

            if (onlyActive) {
                query = query.neq('status', 'inactive');
            }

            const { data, error } = await this.#supabaseClient.executeWithTimeout(query, 2000);
            if (error) {
                Logger.warn('BusinessService', 'Erro/timeout ao listar estabelecimentos no Supabase. Fallback local ativado.', error);
                const fallback = this.#getMockStore();
                return { businesses: onlyActive ? fallback.filter((b) => b.isActive) : fallback, error: error.message };
            }

            const businesses = (data || []).map((row) => Business.fromDatabase(row));
            // Guardar estabelecimentos no cache
            businesses.forEach((b) => {
                BusinessService.#memoryCache.set(b.nif.toLowerCase(), b);
                if (b.slug) BusinessService.#memoryCache.set(b.slug.toLowerCase(), b);
            });
            return { businesses, error: null };
        } catch (error) {
            Logger.warn('BusinessService', 'Exceção/Timeout em getAll:', error);
            const fallback = this.#getMockStore();
            return { businesses: onlyActive ? fallback.filter((b) => b.isActive) : fallback, error: error.message };
        }
    }

    /**
     * Limpa a cache em memória após operações de escrita (criar/editar/eliminar).
     * @returns {void}
     */
    #invalidateCache() {
        BusinessService.#memoryCache.clear();
    }

    /**
     * Cria um estabelecimento no armazenamento local (Mock / Fallback offline).
     * @param {Business} model
     * @returns {{ business: Business|null, error: string|null }}
     */
    #createInMock(model) {
        const store = this.#getMockStore();
        if (store.some((b) => b.nif === model.nif)) {
            return { business: null, error: `Já existe um estabelecimento com o NIF ${model.nif}.` };
        }
        model.id = crypto.randomUUID ? crypto.randomUUID() : `biz-${Date.now()}`;
        store.unshift(model);
        this.#saveMockStore(store);
        this.#invalidateCache();
        return { business: model, error: null };
    }

    /**
     * Atualiza um estabelecimento no armazenamento local (Mock / Fallback offline).
     * @param {string} id
     * @param {Object} dbUpdates
     * @returns {{ business: Business|null, error: string|null }}
     */
    #updateInMock(id, dbUpdates) {
        const store = this.#getMockStore();
        const idx = store.findIndex((b) => b.id === id);
        if (idx === -1) return { business: null, error: 'Estabelecimento não encontrado.' };

        const current = store[idx];
        const updated = Business.fromDatabase({
            id: current.id,
            ...current.toDatabase(),
            ...dbUpdates,
            created_at: current.createdAt
        });
        store[idx] = updated;
        this.#saveMockStore(store);
        this.#invalidateCache();
        return { business: updated, error: null };
    }

    /**
     * Elimina um estabelecimento no armazenamento local (Mock / Fallback offline).
     * @param {string} id
     * @returns {{ success: boolean, error: string|null }}
     */
    #deleteInMock(id) {
        const store = this.#getMockStore().filter((b) => b.id !== id);
        this.#saveMockStore(store);
        this.#invalidateCache();
        return { success: true, error: null };
    }

    /**
     * Cria um novo estabelecimento na base de dados (Portal Admin).
     * @param {Object} payload - Dados do novo cliente.
     * @returns {Promise<{ business: Business|null, error: string|null }>}
     */
    async create(payload) {
        const cleanNif = ValidatorService.sanitizeText(payload.nif, 15).replace(/\s+/g, '');
        if (!/^\d{9}$/.test(cleanNif)) {
            return { business: null, error: 'O NIF deve conter exatamente 9 dígitos numéricos.' };
        }

        const googleUrl = ValidatorService.sanitizeText(payload.googleReviewUrl || payload.google_review_url, 1500);
        if (!ValidatorService.isValidUrl(googleUrl)) {
            return { business: null, error: 'Indique um endereço URL válido (http:// ou https://) para o Google Maps.' };
        }

        const model = new Business({
            nif: cleanNif,
            name: ValidatorService.sanitizeText(payload.name, 120),
            category: ValidatorService.sanitizeText(payload.category || 'Estabelecimento', 80),
            slug: Business.slugify(payload.slug || payload.name),
            email: payload.email ? ValidatorService.sanitizeText(payload.email, 160).toLowerCase() : null,
            logoUrl: payload.logoUrl || payload.logo_url ? ValidatorService.sanitizeText(payload.logoUrl || payload.logo_url, 500) : null,
            googleReviewUrl: googleUrl,
            portalToken: Business.generatePortalToken(),
            status: payload.status || 'trial'
        });

        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            Logger.info('BusinessService', 'Novo estabelecimento criado localmente (Mock/Offline):', model);
            return this.#createInMock(model);
        }

        try {
            const db = this.#supabaseClient.getClient();
            const queryPromise = db
                .from('clients')
                .insert([model.toDatabase()])
                .select()
                .single();

            const { data, error } = await this.#supabaseClient.executeWithTimeout(queryPromise, 2500);

            if (error) {
                if (/fetch|network|timeout|enotfound/i.test(error.message || '')) {
                    Logger.warn('BusinessService', 'Falha de rede ao criar cliente; a gravar localmente:', error);
                    return this.#createInMock(model);
                }
                Logger.error('BusinessService', 'Erro ao criar estabelecimento no Supabase:', error);
                return { business: null, error: error.message || 'Erro ao gravar cliente no Supabase.' };
            }

            const created = Business.fromDatabase(data);
            this.#invalidateCache();
            Logger.info('BusinessService', 'Novo estabelecimento criado no Supabase:', created);
            return { business: created, error: null };
        } catch (error) {
            Logger.warn('BusinessService', 'Exceção/Timeout ao criar estabelecimento; a usar fallback local:', error);
            return this.#createInMock(model);
        }
    }

    /**
     * Atualiza os dados de um estabelecimento existente.
     * @param {string} id - UUID do estabelecimento.
     * @param {Object} updates - Campos a atualizar.
     * @returns {Promise<{ business: Business|null, error: string|null }>}
     */
    async update(id, updates) {
        const dbUpdates = {};
        if (updates.name !== undefined) dbUpdates.name = ValidatorService.sanitizeText(updates.name, 120);
        if (updates.category !== undefined) dbUpdates.category = ValidatorService.sanitizeText(updates.category, 80);
        if (updates.nif !== undefined) dbUpdates.nif = ValidatorService.sanitizeText(updates.nif, 15).replace(/\s+/g, '');
        if (updates.slug !== undefined) dbUpdates.slug = Business.slugify(updates.slug);
        if (updates.email !== undefined) {
            dbUpdates.email = updates.email ? ValidatorService.sanitizeText(updates.email, 160).toLowerCase() : null;
        }
        if (updates.logoUrl !== undefined || updates.logo_url !== undefined) {
            const rawLogo = updates.logoUrl ?? updates.logo_url;
            const cleanLogo = rawLogo ? ValidatorService.sanitizeText(rawLogo, 500) : null;
            if (cleanLogo && !ValidatorService.isValidUrl(cleanLogo)) {
                return { business: null, error: 'O URL do logótipo deve ser um endereço HTTP/HTTPS válido.' };
            }
            dbUpdates.logo_url = cleanLogo;
        }
        if (updates.googleReviewUrl !== undefined || updates.google_review_url !== undefined) {
            const cleanGoogleUrl = ValidatorService.sanitizeText(
                updates.googleReviewUrl ?? updates.google_review_url,
                1500
            );
            if (!ValidatorService.isValidUrl(cleanGoogleUrl)) {
                return { business: null, error: 'Indique um endereço URL válido (http:// ou https://) para o Google.' };
            }
            dbUpdates.google_review_url = cleanGoogleUrl;
        }
        if (updates.portalToken !== undefined || updates.portal_token !== undefined) {
            dbUpdates.portal_token = ValidatorService.sanitizeText(updates.portalToken ?? updates.portal_token, 64);
        }
        if (updates.status !== undefined) {
            dbUpdates.status = updates.status;
            dbUpdates.active = updates.status !== 'inactive';
            if (updates.status === 'trial') {
                dbUpdates.trial_ends_at = addDaysIso(30);
            }
        }
        if (updates.subscriptionEndsAt !== undefined || updates.subscription_ends_at !== undefined) {
            dbUpdates.subscription_ends_at = updates.subscriptionEndsAt ?? updates.subscription_ends_at;
        }
        if (updates.lastPaidAt !== undefined || updates.last_paid_at !== undefined) {
            dbUpdates.last_paid_at = updates.lastPaidAt ?? updates.last_paid_at;
        }

        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            return this.#updateInMock(id, dbUpdates);
        }

        try {
            const db = this.#supabaseClient.getClient();
            const queryPromise = db
                .from('clients')
                .update(dbUpdates)
                .eq('id', id)
                .select()
                .single();

            const { data, error } = await this.#supabaseClient.executeWithTimeout(queryPromise, 2500);

            if (error) {
                if (/fetch|network|timeout|enotfound/i.test(error.message || '')) {
                    Logger.warn('BusinessService', 'Falha de rede ao atualizar cliente; a gravar localmente:', error);
                    return this.#updateInMock(id, dbUpdates);
                }
                Logger.error('BusinessService', 'Erro ao atualizar estabelecimento no Supabase:', error);
                return { business: null, error: error.message };
            }
            this.#invalidateCache();
            return { business: Business.fromDatabase(data), error: null };
        } catch (error) {
            Logger.warn('BusinessService', 'Exceção/Timeout ao atualizar estabelecimento; a usar fallback local:', error);
            return this.#updateInMock(id, dbUpdates);
        }
    }

    /**
     * Regista o pagamento mensal (35€) de um estabelecimento, ativando a conta por +30 dias.
     * @param {string} id - UUID do estabelecimento.
     * @param {number} [days=30] - Dias de validade a adicionar.
     * @returns {Promise<{ business: Business|null, error: string|null }>}
     */
    async recordMonthlyPayment(id, days = 30) {
        const nowIso = new Date().toISOString();
        const nextDueIso = addDaysIso(days);
        return this.update(id, {
            status: 'active',
            lastPaidAt: nowIso,
            subscriptionEndsAt: nextDueIso
        });
    }

    /**
     * Elimina um estabelecimento pelo seu UUID.
     * @param {string} id - UUID do estabelecimento.
     * @returns {Promise<{ success: boolean, error: string|null }>}
     */
    async delete(id) {
        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            return this.#deleteInMock(id);
        }

        try {
            const db = this.#supabaseClient.getClient();
            const { error } = await this.#supabaseClient.executeWithTimeout(
                db.from('clients').delete().eq('id', id),
                2500
            );
            if (error) {
                if (/fetch|network|timeout|enotfound/i.test(error.message || '')) {
                    Logger.warn('BusinessService', 'Falha de rede ao eliminar cliente; a eliminar localmente:', error);
                    return this.#deleteInMock(id);
                }
                Logger.error('BusinessService', 'Erro ao eliminar estabelecimento:', error);
                return { success: false, error: error.message };
            }
            this.#invalidateCache();
            return { success: true, error: null };
        } catch (error) {
            Logger.warn('BusinessService', 'Exceção/Timeout ao eliminar estabelecimento; a usar fallback local:', error);
            return this.#deleteInMock(id);
        }
    }
}

