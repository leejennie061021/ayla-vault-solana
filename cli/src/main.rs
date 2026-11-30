use std::{env, process::ExitCode};

const UNIT: u64 = 1_000_000;

enum Operation {
    Deposit,
    Withdraw,
}

impl Operation {
    fn parse(value: &str) -> Result<Self, &'static str> {
        match value {
            "deposit" => Ok(Self::Deposit),
            "withdraw" => Ok(Self::Withdraw),
            _ => Err("use deposit or withdraw"),
        }
    }

    fn output(&self) -> &'static str {
        match self {
            Self::Deposit => "tKZT-S",
            Self::Withdraw => "tKZT",
        }
    }
}

fn parse_units(value: &str) -> Result<u64, &'static str> {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if whole.is_empty()
        || fraction.len() > 6
        || (value.contains('.') && fraction.is_empty())
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|c| c.is_ascii_digit())
    {
        return Err("enter a positive decimal amount with up to 6 decimal places");
    }
    let units = whole
        .parse::<u64>()
        .ok()
        .and_then(|whole| whole.checked_mul(UNIT))
        .ok_or("amount exceeds u64")?;
    let fraction = fraction.parse::<u64>().unwrap_or(0) * 10u64.pow(6 - fraction.len() as u32);
    units
        .checked_add(fraction)
        .filter(|v| *v > 0)
        .ok_or("amount is zero or exceeds u64")
}

fn run() -> Result<(), &'static str> {
    let args: Vec<String> = env::args().skip(1).collect();
    let [operation, amount] = args.as_slice() else {
        return Err("usage: ayla-cli <deposit|withdraw> <amount>");
    };
    let operation = Operation::parse(operation)?;
    let units = parse_units(amount)?;
    println!(
        "{}.{:06} {} ({units} base units)",
        units / UNIT,
        units % UNIT,
        operation.output()
    );
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_amounts() {
        assert_eq!(parse_units("0.000001"), Ok(1));
        assert_eq!(parse_units("18446744073709.551615"), Ok(u64::MAX));
        for invalid in ["0", "1.", "1e2", "-1", "0.0000001", "18446744073709.551616"] {
            assert!(parse_units(invalid).is_err());
        }
    }
}
