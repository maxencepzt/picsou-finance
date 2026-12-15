//! MonteCarloSimulator: thousands of possible futures for the investable portfolio, month by
//! month (`docs/features/goal-recurring-investment.md`, "Risk").
//!
//! The four scenario curves of the projection never have a bad year. This draws the bad years:
//! each month, equities and crypto take a random return around their expected rate, and the
//! spread of the results says how likely each outcome is and what the road there looks like.
//!
//! Pure arithmetic on f64, as in Java: these are probabilities, not ledger amounts, and Decimal
//! would make several million draws per request needlessly slow.

use crate::ledger::model::WealthTier;

/// Annual volatility per tier, in percent. Long-run figures (a world equity index over several
/// decades; Bitcoin's deliberately wide range), not the member's own history, which is too short
/// to estimate one. Other tiers do not move randomly.
pub fn volatility(tier: WealthTier) -> f64 {
    match tier {
        WealthTier::Equity => 16.0,
        WealthTier::Crypto => 60.0,
        _ => 0.0,
    }
}

/// Equities and crypto fall together more often than not.
const EQUITY_CRYPTO_CORRELATION: f64 = 0.4;

/// Enough for stable 5th-95th percentiles (about +-1 % between seeds); a 40-year run is a few
/// million draws, well under a second on a Raspberry Pi.
pub const PATHS: usize = 4000;

/// A drop from a previous high that counts as a hard stretch.
pub const DRAWDOWN_THRESHOLD: f64 = 0.20;

/// Java's SplittableRandom stream (SplitMix64), so a seed draws the same futures on every build
/// and every machine, whatever version of the rand crate is around.
struct SplitMix64 {
    seed: u64,
    spare: Option<f64>,
}

impl SplitMix64 {
    const GOLDEN_GAMMA: u64 = 0x9e37_79b9_7f4a_7c15;

    fn new(seed: u64) -> Self {
        Self { seed, spare: None }
    }

    fn next_u64(&mut self) -> u64 {
        self.seed = self.seed.wrapping_add(Self::GOLDEN_GAMMA);
        let mut z = self.seed;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// Uniform in [0, 1), as SplittableRandom.nextDouble.
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / (1_u64 << 53) as f64)
    }

    /// A standard normal draw, Marsaglia's polar method (two per accepted pair).
    fn next_gaussian(&mut self) -> f64 {
        if let Some(spare) = self.spare.take() {
            return spare;
        }
        loop {
            let u = 2.0 * self.next_f64() - 1.0;
            let v = 2.0 * self.next_f64() - 1.0;
            let s = u * u + v * v;
            if s > 0.0 && s < 1.0 {
                let factor = (-2.0 * s.ln() / s).sqrt();
                self.spare = Some(v * factor);
                return u * factor;
            }
        }
    }
}

/// Money that grows at one expected rate, optionally fed every month.
#[derive(Debug, Clone)]
pub struct Source {
    pub tier: WealthTier,
    pub annual_percent: f64,
    pub start: f64,
    pub monthly: f64,
    /// For each month index from 1 to the horizon, whether the contribution is paid; index 0 is
    /// unused.
    pub active: Vec<bool>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    /// For each year from 0 to the horizon, the portfolio value of every path, sorted ascending
    /// so percentiles are a lookup.
    pub yearly: Vec<Vec<f64>>,
    /// For each year, the capital paid in (the same on every path).
    pub contributed: Vec<f64>,
    /// Each path's largest fall from a previous high, as a fraction.
    pub worst_drawdowns: Vec<f64>,
}

impl Outcome {
    /// The value below which `percent` of the paths end, in a given year.
    pub fn percentile(&self, year: usize, percent: f64) -> f64 {
        at(&self.yearly[year], percent)
    }

    /// Share of paths that end the horizon below what was paid in.
    pub fn share_below_contributed(&self) -> f64 {
        let last = self.yearly.len() - 1;
        let floor = self.contributed[last];
        share(&self.yearly[last], |v| v < floor - 0.005)
    }

    /// Share of paths that fell at least DRAWDOWN_THRESHOLD from a previous high.
    pub fn share_with_drawdown(&self) -> f64 {
        share(&self.worst_drawdowns, |d| d >= DRAWDOWN_THRESHOLD)
    }

    pub fn median_worst_drawdown(&self) -> f64 {
        let mut sorted = self.worst_drawdowns.clone();
        sorted.sort_by(f64::total_cmp);
        at(&sorted, 50.0)
    }
}

pub fn run(sources: &[Source], years: usize, paths: usize, seed: u64) -> Outcome {
    let months = years * 12;
    let mut random = SplitMix64::new(seed);

    // Per-source constants, computed once rather than in the inner loop.
    let mut steady = Vec::with_capacity(sources.len());
    let mut drift = Vec::with_capacity(sources.len());
    let mut sigma = Vec::with_capacity(sources.len());
    for source in sources {
        let annual = source.annual_percent.max(-99.0) / 100.0;
        let vol = volatility(source.tier) / 100.0;
        steady.push((1.0 + annual).powf(1.0 / 12.0));
        // Log-normal returns whose expected value is the stated rate: the mean path matches the
        // reference curve, and the median sits below it by the volatility drag.
        drift.push(((1.0 + annual).ln() - vol * vol / 2.0) / 12.0);
        sigma.push(vol / 12.0_f64.sqrt());
    }

    let mut contributed = vec![0.0; years + 1];
    let mut paid_in: f64 = sources.iter().map(|s| s.start).sum();
    contributed[0] = paid_in;
    for m in 1..=months {
        for source in sources {
            if source.active[m] {
                paid_in += source.monthly;
            }
        }
        if m % 12 == 0 {
            contributed[m / 12] = paid_in;
        }
    }

    let mut yearly = vec![vec![0.0; paths]; years + 1];
    let mut worst = vec![0.0; paths];
    let mut amounts = vec![0.0; sources.len()];
    let rest = (1.0 - EQUITY_CRYPTO_CORRELATION * EQUITY_CRYPTO_CORRELATION).sqrt();

    for p in 0..paths {
        let mut total = 0.0;
        for (s, source) in sources.iter().enumerate() {
            amounts[s] = source.start;
            total += amounts[s];
        }
        yearly[0][p] = total;
        // The fall is measured on what the market did, not on the balance: a month of fresh
        // money would otherwise hide part of a crash. `index` compounds the portfolio's monthly
        // return alone, flows excluded.
        let mut index = 1.0;
        let mut peak: f64 = 1.0;
        let mut deepest: f64 = 0.0;
        for m in 1..=months {
            // One market per month: every equity pot takes the same shock, and crypto's is partly
            // the same one.
            let equity_shock = random.next_gaussian();
            let crypto_shock =
                EQUITY_CRYPTO_CORRELATION * equity_shock + rest * random.next_gaussian();
            let before = total;
            let mut grown = 0.0;
            total = 0.0;
            for (s, source) in sources.iter().enumerate() {
                let factor = match source.tier {
                    WealthTier::Equity => (drift[s] + sigma[s] * equity_shock).exp(),
                    WealthTier::Crypto => (drift[s] + sigma[s] * crypto_shock).exp(),
                    _ => steady[s],
                };
                amounts[s] *= factor;
                grown += amounts[s];
                if source.active[m] {
                    amounts[s] += source.monthly;
                }
                total += amounts[s];
            }
            if before > 0.0 {
                index *= grown / before;
            }
            peak = peak.max(index);
            deepest = deepest.max((peak - index) / peak);
            if m % 12 == 0 {
                yearly[m / 12][p] = total;
            }
        }
        worst[p] = deepest;
    }

    for year in &mut yearly {
        year.sort_by(f64::total_cmp);
    }
    Outcome {
        yearly,
        contributed,
        worst_drawdowns: worst,
    }
}

/// Nearest-rank percentile of a sorted slice.
fn at(sorted: &[f64], percent: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let index = (percent / 100.0 * sorted.len() as f64).ceil() as i64 - 1;
    sorted[index.clamp(0, sorted.len() as i64 - 1) as usize]
}

fn share(values: &[f64], test: impl Fn(f64) -> bool) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.iter().filter(|v| test(**v)).count() as f64 / values.len() as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn never(years: usize) -> Vec<bool> {
        vec![false; years * 12 + 1]
    }

    fn always(years: usize) -> Vec<bool> {
        let mut active = vec![true; years * 12 + 1];
        active[0] = false;
        active
    }

    fn source(tier: WealthTier, rate: f64, start: f64, monthly: f64, active: Vec<bool>) -> Source {
        Source {
            tier,
            annual_percent: rate,
            start,
            monthly,
            active,
        }
    }

    #[test]
    fn split_mix_is_javas_splittable_random() {
        // new SplittableRandom(42).nextLong(), twice, in Java 21.
        let mut random = SplitMix64::new(42);
        assert_eq!(random.next_u64() as i64, -4767286540954276203);
        assert_eq!(random.next_u64() as i64, 2949826092126892291);
    }

    #[test]
    fn a_passbook_has_no_risk_so_every_future_is_the_same() {
        let s = source(WealthTier::SafetyNet, 2.0, 10_000.0, 0.0, never(10));
        let result = run(&[s], 10, 500, 1);
        let compounded = 10_000.0 * 1.02_f64.powi(10);
        assert!((result.percentile(10, 5.0) - compounded).abs() <= 0.01);
        assert!((result.percentile(10, 95.0) - compounded).abs() <= 0.01);
        assert_eq!(result.share_with_drawdown(), 0.0);
        assert_eq!(result.share_below_contributed(), 0.0);
    }

    #[test]
    fn the_same_seed_draws_the_same_futures() {
        let s = source(WealthTier::Equity, 7.5, 50_000.0, 300.0, always(20));
        let first = run(std::slice::from_ref(&s), 20, 1000, 42);
        let second = run(&[s], 20, 1000, 42);
        assert_eq!(first, second);
    }

    #[test]
    fn equities_spread_around_their_expected_rate_with_the_median_below_the_mean() {
        let s = source(WealthTier::Equity, 7.5, 100_000.0, 0.0, never(20));
        let result = run(&[s], 20, 4000, 7);
        let steady = 100_000.0 * 1.075_f64.powi(20);
        let mean = result.yearly[20].iter().sum::<f64>() / result.yearly[20].len() as f64;
        // The mean path is the reference curve; the volatility drag puts the median under it.
        assert!((mean - steady).abs() <= steady * 0.06, "{mean} vs {steady}");
        assert!(result.percentile(20, 50.0) < steady);
        assert!(result.percentile(20, 10.0) < result.percentile(20, 50.0));
        assert!(result.percentile(20, 90.0) > result.percentile(20, 50.0));
        // Over twenty years an equity portfolio almost always goes through a 20 % fall.
        assert!(result.share_with_drawdown() > 0.5);
    }

    #[test]
    fn contributions_are_paid_only_while_the_plan_is_active() {
        let mut first_year = vec![false; 2 * 12 + 1];
        first_year[1..13].fill(true);
        let plan = source(WealthTier::SafetyNet, 0.0, 0.0, 100.0, first_year);
        let result = run(&[plan], 2, 10, 1);
        assert_eq!(result.contributed, vec![0.0, 1200.0, 1200.0]);
        assert!((result.percentile(2, 50.0) - 1200.0).abs() <= 0.01);
    }

    #[test]
    fn fresh_money_does_not_hide_a_fall() {
        // The same market, once with a large monthly contribution and once without: the deepest
        // fall is a property of the market, so both must report the same one.
        let alone = source(WealthTier::Equity, 7.5, 20_000.0, 0.0, never(20));
        let fed = source(WealthTier::Equity, 7.5, 20_000.0, 2_000.0, always(20));
        let without = run(&[alone], 20, 500, 3);
        let with = run(&[fed], 20, 500, 3);
        assert!((with.median_worst_drawdown() - without.median_worst_drawdown()).abs() <= 1e-9);
        assert_eq!(with.share_with_drawdown(), without.share_with_drawdown());
    }
}
