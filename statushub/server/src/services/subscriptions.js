import { newId } from '../ids.js';
import { httpError } from '../errors.js';

export function createSubscriptionService({ store, config }) {
  function limitsFor(plan) {
    if (plan === 'pro') return config.proMaxSessions;
    return config.freeMaxSessions;
  }

  function isActive(sub) {
    if (!sub) return false;
    if (sub.status === 'canceled') return false;
    if (sub.status === 'expired') return false;
    if (sub.current_period_end && new Date(sub.current_period_end).getTime() < Date.now()) {
      return false;
    }
    return sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due';
  }

  return {
    limitsFor,
    isActive,

    async ensureForUser(userId, plan = config.defaultPlan) {
      const existing = await store.queryOne('SELECT * FROM subscriptions WHERE user_id = ?', [userId]);
      if (existing) return this.refresh(existing);
      const now = new Date().toISOString();
      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const row = {
        id: newId(),
        user_id: userId,
        plan,
        status: 'active',
        max_sessions: limitsFor(plan),
        current_period_end: periodEnd,
        created_at: now,
        updated_at: now
      };
      await store.run(
        `INSERT INTO subscriptions (id, user_id, plan, status, max_sessions, current_period_end, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.user_id, row.plan, row.status, row.max_sessions, row.current_period_end, row.created_at, row.updated_at]
      );
      return row;
    },

    async refresh(sub) {
      if (!sub) return sub;
      if (sub.current_period_end && new Date(sub.current_period_end).getTime() < Date.now() && sub.status === 'active') {
        await store.run(
          'UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ?',
          ['expired', new Date().toISOString(), sub.id]
        );
        return { ...sub, status: 'expired' };
      }
      return sub;
    },

    async getForUser(userId) {
      const sub = await store.queryOne('SELECT * FROM subscriptions WHERE user_id = ?', [userId]);
      return this.refresh(sub);
    },

    async assertCanCreateSession(userId) {
      const sub = await this.ensureForUser(userId);
      if (!isActive(sub)) {
        throw httpError(402, 'Your subscription is not active. Existing WhatsApp data was kept.', 'SUBSCRIPTION_INACTIVE');
      }
      const countRow = await store.queryOne(
        'SELECT COUNT(*) AS count FROM whatsapp_sessions WHERE user_id = ?',
        [userId]
      );
      const count = Number(countRow?.count || 0);
      if (count >= sub.max_sessions) {
        throw httpError(403, 'You have reached the WhatsApp connection limit for your plan', 'SESSION_LIMIT');
      }
      return sub;
    },

    async assertCanUsePremium(userId) {
      const sub = await this.ensureForUser(userId);
      if (!isActive(sub)) {
        throw httpError(402, 'Your subscription is not active', 'SUBSCRIPTION_INACTIVE');
      }
      return sub;
    },

    publicView(sub) {
      if (!sub) return null;
      return {
        plan: sub.plan,
        status: sub.status,
        maxSessions: sub.max_sessions,
        currentPeriodEnd: sub.current_period_end,
        active: isActive(sub)
      };
    },

    /**
     * Payment failures must never delete WhatsApp auth data.
     * past_due keeps sessions; expired blocks new connections only.
     */
    async applyStripeEvent(event) {
      const type = event?.type;
      const obj = event?.data?.object || {};
      const subscriptionId = obj.subscription || obj.id;
      if (!subscriptionId) return { ignored: true };
      const row = await store.queryOne(
        'SELECT * FROM subscriptions WHERE stripe_subscription_id = ?',
        [subscriptionId]
      );
      if (!row) return { ignored: true };
      const now = new Date().toISOString();
      if (type === 'invoice.payment_failed') {
        await store.run(
          'UPDATE subscriptions SET status = ?, last_payment_error = ?, updated_at = ? WHERE id = ?',
          ['past_due', 'invoice.payment_failed', now, row.id]
        );
        return { updated: true, status: 'past_due' };
      }
      if (type === 'customer.subscription.deleted') {
        await store.run(
          'UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ?',
          ['expired', now, row.id]
        );
        return { updated: true, status: 'expired' };
      }
      if (type === 'invoice.paid' || type === 'customer.subscription.updated') {
        const periodEnd = obj.current_period_end
          ? new Date(obj.current_period_end * 1000).toISOString()
          : row.current_period_end;
        await store.run(
          'UPDATE subscriptions SET status = ?, current_period_end = ?, last_payment_error = NULL, updated_at = ? WHERE id = ?',
          ['active', periodEnd, now, row.id]
        );
        return { updated: true, status: 'active' };
      }
      return { ignored: true };
    }
  };
}
