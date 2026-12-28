pub trait OrErr<T> {
    fn or_err<E>(
        self: &Self,
        get_error: impl FnOnce() -> E,
    ) -> Result<T, E>;
}

impl<T: Clone> OrErr<T> for Option<T> {
    fn or_err<E>(
        self: &Self,
        get_error: impl FnOnce() -> E,
    ) -> Result<T, E> {
        self.as_ref()
            .map(|value| Ok(value.clone()))
            .unwrap_or_else(|| Err(get_error()))
    }
}
