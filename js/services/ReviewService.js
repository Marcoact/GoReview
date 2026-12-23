/**
 * @fileoverview Serviço de Lógica do Filtro Ético, Gravação de Avaliações e Relatórios (js/services/ReviewService.js)
 */

import { DEFAULT_MOCK_REVIEWS, ENV } from '../config/env.js';
import { Logger } from '../core/Logger.js';
import { SupabaseClient } from '../core/SupabaseClient.js';
import { Review } from '../models/Review.js';
import { ValidatorService } from './ValidatorService.js';

/**
 * Serviço responsável pela regra de negócio do "Filtro Ético" e persistência de avaliações.
 */
export class ReviewService {
    /** @type {SupabaseClient} */
    #supabaseClient;

    /**
     * Cache em memória para relatórios (evita esperas repetidas ao alternar meses).
     * @type {Map<string, { data: Array, ts: number }>}
     */
    static #reviewsCache = new Map();

    /**
     * @param {SupabaseClient} [supabaseClientInstance=SupabaseClient.getInstance()] - Instância Singleton do SupabaseClient.
     */
    constructor(supabaseClientInstance = SupabaseClient.getInstance()) {
        this.#supabaseClient = supabaseClientInstance;
    }

    /**
     * Avalia a classificação escolhida pelo utilizador segundo a regra do "Filtro Ético".
     * - 4 ou 5 estrelas: Positiva -> grava imediatamente e redireciona para o Google Maps.
     * - 1, 2 ou 3 estrelas: Retida -> bloqueia redirecionamento e abre a Caixa de Reclamações Interna.
     * @param {number} rating - Classificação de 1 a 5 estrelas.
     * @returns {{ isValid: boolean, isPositive: boolean, shouldRedirectToGoogle: boolean, shouldOpenPrivateForm: boolean }}
     */
    processRating(rating) {
        const numericRating = Number(rating);
        const isValid = ValidatorService.isValidRating(numericRating);

        if (!isValid) {
            Logger.warn('ReviewService', `Classificação inválida recebida em processRating: ${rating}`);
            return {
                isValid: false,
                isPositive: false,
                shouldRedirectToGoogle: false,
                shouldOpenPrivateForm: false
            };
        }

        const isPositive = numericRating >= ENV.POSITIVE_RATING_THRESHOLD;
        Logger.info(
            'ReviewService',
            `Filtro Ético processou ${numericRating}★ -> ${isPositive ? 'Redirecionar Google Maps' : 'Abrir Caixa de Reclamações'}`
        );

        return {
            isValid: true,
            isPositive,
            shouldRedirectToGoogle: isPositive,
            shouldOpenPrivateForm: !isPositive
        };
    }

    /**
     * Persiste uma instância de `Review` na base de dados Supabase (com fallback para Mock Store).
     * @param {Review} reviewModel - Instância do modelo `Review`.
     * @returns {Promise<{ success: boolean, error: string|null }>}
     */
    async submitReview(reviewModel) {
        if (!(reviewModel instanceof Review)) {
            throw new Error('O parâmetro enviado para submitReview deve ser uma instância da classe Review.');
        }

        if (!ValidatorService.isValidRating(reviewModel.rating)) {
            return { success: false, error: 'A classificação deve ser um valor inteiro entre 1 e 5 estrelas.' };
        }

        // Proteção Anti-Spam (cooldown de 3 minutos por estabelecimento para reclamações privadas)
        if (!reviewModel.isPositive() && reviewModel.clientId) {
            const cooldownError = this.#checkSpamCooldown(reviewModel.clientId);
            if (cooldownError) {
                return { success: false, error: cooldownError };
            }
        }

        // Sanitizar inputs de texto contra XSS antes de persistir
        reviewModel.comment = reviewModel.comment ? ValidatorService.sanitizeText(reviewModel.comment, 1000) : null;
        reviewModel.customerContact = reviewModel.customerContact
            ? ValidatorService.sanitizeText(reviewModel.customerContact, 160)
            : null;

        const payload = reviewModel.toDatabase();
        Logger.info('ReviewService', 'A submeter avaliação:', payload);

        // Invalidar cache de relatório desta empresa para refletir imediatamente a nova avaliação
        if (payload.client_id) {
            ReviewService.#reviewsCache.delete(payload.client_id);
        }

        // Registar timestamp anti-spam para reclamações privadas
        if (!reviewModel.isPositive() && payload.client_id) {
            this.#recordSpamTimestamp(payload.client_id);
        }

        if (this.#supabaseClient.isMockMode() || this.#supabaseClient.isTemporarilyOffline()) {
            this.#saveToMockReviews(payload);
            return { success: true, error: null };
        }

        try {
            const db = this.#supabaseClient.getClient();
            const { error } = await this.#supabaseClient.executeWithTimeout(
                db.from('reviews').insert([payload]),
                2500
            );

            if (error) {
                Logger.warn('ReviewService', 'Falha/Timeout ao gravar avaliação no Supabase. A guardar em Mock Store local.', error);
                this.#saveToMockReviews(payload);
                return { success: true, error: null };
            }

            Logger.info('ReviewService', 'Avaliação registada com sucesso no Supabase.');
            return { success: true, error: null };
        } catch (unexpectedError) {
            Logger.warn('ReviewService', 'Exceção/Timeout em submitReview:', unexpectedError);
            this.#saveToMockReviews(payload);
            return { success: true, error: null };
        }
    }

    /**
     * Verifica se o dispositivo já submeteu uma reclamação para esta empresa nos últimos 3 minutos.
     * @param {string} clientId
     * @returns {string|null} Mensagem de erro se bloqueado, ou `null` se permitido.
     */
    #checkSpamCooldown(clientId) {
        try {
            const key = `goreview_last_complaint_${clientId}`;
            const lastTs = Number(localStorage.getItem(key) || 0);
            const cooldownMs = 3 * 60 * 1000;
            if (lastTs && Date.now() - lastTs < cooldownMs) {
                const secsLeft = Math.ceil((cooldownMs - (Date.now() - lastTs)) / 1000);
                const mins = Math.floor(secsLeft / 60);
                const secs = secsLeft % 60;
                const waitText = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
                return `Já registámos a sua mensagem recentemente. Aguarde ${waitText} antes de enviar uma nova reclamação.`;
            }
        } catch (_) {}
        return null;
    }

    /**
     * Regista o timestamp da última reclamação enviada para este estabelecimento.
     * @param {string} clientId
     */
    #recordSpamTimestamp(clientId) {
        try {
            localStorage.setItem(`goreview_last_complaint_${clientId}`, String(Date.now()));
        } catch (_) {}
    }

    /**
     * Guarda um registo de avaliação no armazenamento local (Mock Mode).
     * @param {Object} dbRecord - Registo formatado para a tabela `reviews`.
     * @returns {void}
     */
    #saveToMockReviews(dbRecord) {
        try {
            const raw = localStorage.getItem(ENV.STORAGE_KEYS.REVIEWS);
            const list = raw ? JSON.parse(raw) : [];
            list.unshift({
                id: crypto.randomUUID ? crypto.randomUUID() : `rev-${Date.now()}`,
                ...dbRecord,
                created_at: new Date().toISOString()
            });
            localStorage.setItem(ENV.STORAGE_KEYS.REVIEWS, JSON.stringify(list.slice(0, 300)));
        } catch (error) {
            Logger.warn('ReviewService', 'Não foi possível guardar avaliação no localStorage.', error);
        }
    }

    /**
     * Gera o relatório mensal agregado e a query SQL de um estabelecimento.
     * @param {import('../models/Business.js').Business} business - Instância do estabelecimento.
     * @param {string} [monthFilter] - Filtro de mês (`YYYY-MM`) ou `'all'`.
     * @returns {Promise<{ report: Object|null, error: string|null }>}
     */
    async getMonthlyReport(business, monthFilter = new Date().toISOString().slice(0, 7)) {
        Logger.info('ReviewService', `A gerar relatório mensal para "${business.name}" (${monthFilter})`);
        let rawReviews = [];

        const cached = ReviewService.#reviewsCache.get(business.id);
        if (cached && (Date.now() - cached.ts) < 30000) {
            rawReviews = cached.data;
        } else if (!this.#supabaseClient.isMockMode() && !this.#supabaseClient.isTemporarilyOffline()) {
            try {
                const db = this.#supabaseClient.getClient();
                const queryPromise = db
                    .from('reviews')
                    .select('*')
                    .eq('client_id', business.id)
                    .order('created_at', { ascending: false });

                const { data, error } = await this.#supabaseClient.executeWithTimeout(queryPromise, 1200);

                if (!error && Array.isArray(data)) {
                    rawReviews = data;
                    ReviewService.#reviewsCache.set(business.id, { data, ts: Date.now() });
                }
            } catch (error) {
                Logger.warn('ReviewService', 'Falha ou timeout ao obter reviews do Supabase; a usar dados locais.', error);
            }
        }

        // Fallback para Mock Reviews caso a empresa seja de demonstração local ou esteja em Mock Mode
        if (rawReviews.length === 0) {
            try {
                const localRaw = JSON.parse(localStorage.getItem(ENV.STORAGE_KEYS.REVIEWS) || '[]');
                const combined = [...localRaw, ...DEFAULT_MOCK_REVIEWS];
                rawReviews = combined.filter((r) => r.client_id === business.id);
            } catch (_) {
                rawReviews = DEFAULT_MOCK_REVIEWS.filter((r) => r.client_id === business.id);
            }
        }

        const localResolvedMap = this.#getLocalResolvedMap();
        let reviews = rawReviews.map((row) => {
            const rev = Review.fromDatabase(row);
            if (rev.id && localResolvedMap[rev.id] !== undefined) {
                rev.resolved = Boolean(localResolvedMap[rev.id]);
            }
            return rev;
        });
        if (monthFilter && monthFilter !== 'all') {
            reviews = reviews.filter((r) => (r.createdAt || '').startsWith(monthFilter));
        }

        reviews.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const total = reviews.length;
        const sumRatings = reviews.reduce((acc, r) => acc + r.rating, 0);
        const avgRating = total > 0 ? Number((sumRatings / total).toFixed(2)) : 0;

        /** @type {Record<number, number>} */
        const starsBreakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        reviews.forEach((r) => {
            if (starsBreakdown[r.rating] !== undefined) {
                starsBreakdown[r.rating] += 1;
            }
        });

        const positiveCount = starsBreakdown[4] + starsBreakdown[5];
        const complaintsCount = starsBreakdown[1] + starsBreakdown[2] + starsBreakdown[3];
        const complaintsList = reviews.filter((r) => !r.isPositive());

        return {
            report: {
                client: business,
                monthFilter,
                generatedAt: new Date().toISOString(),
                total,
                avgRating,
                positiveCount,
                complaintsCount,
                positiveRate: total > 0 ? Math.round((positiveCount / total) * 100) : 0,
                starsBreakdown,
                complaintsList,
                allReviews: reviews,
                sqlQuery: this.buildReportSqlQuery(business, monthFilter)
            },
            error: null
        };
    }

    /**
     * Marca ou desmarca uma crítica privada como "Resolvida" (Supabase + fallback localStorage).
     * @param {string} reviewId - ID da crítica.
     * @param {boolean} resolved - Novo estado (`true` = resolvida).
     * @param {string|null} [businessId=null] - UUID da empresa para invalidar a cache.
     * @returns {Promise<{ success: boolean }>}
     */
    async toggleComplaintResolved(reviewId, resolved, businessId = null) {
        if (!reviewId) return { success: false };

        const map = this.#getLocalResolvedMap();
        map[reviewId] = Boolean(resolved);
        try {
            localStorage.setItem('goreview_resolved_reviews_v1', JSON.stringify(map));
        } catch (_) {}

        if (businessId) {
            ReviewService.#reviewsCache.delete(businessId);
        }

        if (!this.#supabaseClient.isMockMode() && !this.#supabaseClient.isTemporarilyOffline()) {
            try {
                const db = this.#supabaseClient.getClient();
                await this.#supabaseClient.executeWithTimeout(
                    db.from('reviews').update({ resolved: Boolean(resolved) }).eq('id', reviewId),
                    2000
                );
            } catch (err) {
                Logger.warn('ReviewService', 'Estado de resolução guardado localmente (Supabase indisponível/coluna pendente).', err);
            }
        }

        return { success: true };
    }

    /**
     * Lê o mapa local de estados resolvidos por ID de crítica.
     * @returns {Record<string, boolean>}
     */
    #getLocalResolvedMap() {
        try {
            const raw = localStorage.getItem('goreview_resolved_reviews_v1');
            const parsed = raw ? JSON.parse(raw) : {};
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    /**
     * Constrói a query SQL oficial para extração do relatório no Supabase.
     * @param {import('../models/Business.js').Business} business - Estabelecimento alvo.
     * @param {string} [monthFilter='all'] - Mês no formato `YYYY-MM` ou `'all'`.
     * @returns {string} Script SQL formatado.
     */
    buildReportSqlQuery(business, monthFilter = 'all') {
        const whereMonth =
            monthFilter && monthFilter !== 'all'
                ? `\n  AND to_char(r.created_at, 'YYYY-MM') = '${monthFilter}'`
                : '';

        return `-- ============================================================================
-- Relatório Mensal GoReview — ${business.name} (NIF: ${business.nif})
-- Período: ${monthFilter === 'all' ? 'Histórico Completo' : monthFilter}
-- ============================================================================

-- 1. Métricas Agregadas e Distribuição de Estrelas
SELECT
    c.name AS estabelecimento,
    c.nif,
    c.status AS estado_conta,
    COUNT(r.id) AS total_avaliacoes,
    ROUND(AVG(r.rating)::numeric, 2) AS media_estrelas,
    COUNT(r.id) FILTER (WHERE r.rating >= 4) AS enviadas_google_maps,
    COUNT(r.id) FILTER (WHERE r.rating <= 3) AS retidas_caixa_reclamacoes,
    COUNT(r.id) FILTER (WHERE r.rating = 5) AS estrelas_5,
    COUNT(r.id) FILTER (WHERE r.rating = 4) AS estrelas_4,
    COUNT(r.id) FILTER (WHERE r.rating = 3) AS estrelas_3,
    COUNT(r.id) FILTER (WHERE r.rating = 2) AS estrelas_2,
    COUNT(r.id) FILTER (WHERE r.rating = 1) AS estrelas_1
FROM public.clients c
LEFT JOIN public.reviews r ON r.client_id = c.id
WHERE c.nif = '${business.nif}'${whereMonth}
GROUP BY c.id, c.name, c.nif, c.status;

-- 2. Listagem Detalhada de Críticas e Feedbacks Internos (1 a 3 Estrelas)
SELECT
    to_char(r.created_at, 'DD/MM/YYYY HH24:MI') AS data_hora,
    r.rating AS classificacao,
    r.comment AS critica_feedback,
    COALESCE(r.contact_info, 'Anónimo') AS contacto_cliente
FROM public.reviews r
JOIN public.clients c ON c.id = r.client_id
WHERE c.nif = '${business.nif}'
  AND r.rating <= 3${whereMonth}
ORDER BY r.created_at DESC;`;
    }
}

