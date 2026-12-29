use std::io::Cursor;

use image::{ImageFormat, ImageReader};
use spacetimedb::{FileId, ReducerContext};

/// The editor shrinks pictures to fit before sending them.
const MAX_BYTES: usize = 100_000;
const MAX_HEIGHT: u32 = 256;
const MAX_WIDTH: u32 = 512;

/// Checks a picture and keeps it in File Storage. It comes through a reducer because a module never
/// gets to see the contents of a file that's uploaded straight there.
pub fn store(ctx: &ReducerContext, picture: Vec<u8>) -> Result<FileId, String> {
    let format = check(&picture)?;
    ctx.files()
        .create(picture, Some(format.to_mime_type().to_string()))
        .map_err(|error| format!("Could not store the portrait: {error}"))
}

fn check(picture: &[u8]) -> Result<ImageFormat, String> {
    const NOT_A_PICTURE: &str = "The portrait has to be a PNG, JPEG or WebP picture.";
    if picture.len() > MAX_BYTES {
        return Err(format!("The portrait is too large. It can be up to {} KB.", MAX_BYTES / 1000));
    }
    let format = image::guess_format(picture).map_err(|_| NOT_A_PICTURE)?;
    if !matches!(format, ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP) {
        return Err(NOT_A_PICTURE.to_string());
    }
    // Before decoding, as a small file can claim to be an enormous picture.
    let (width, height) = ImageReader::with_format(Cursor::new(picture), format)
        .into_dimensions()
        .map_err(|_| NOT_A_PICTURE)?;
    if width > MAX_WIDTH || height > MAX_HEIGHT {
        return Err(format!("The portrait can be up to {MAX_WIDTH} by {MAX_HEIGHT} pixels."));
    }
    // Finds pictures that are broken or cut short.
    ImageReader::with_format(Cursor::new(picture), format).decode().map_err(|_| "The portrait is damaged.")?;
    Ok(format)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(width: u32, height: u32, format: ImageFormat) -> Vec<u8> {
        let mut bytes = Cursor::new(vec![]);
        image::DynamicImage::new_rgb8(width, height).write_to(&mut bytes, format).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn accepts_the_three_formats() {
        for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::WebP] {
            assert_eq!(check(&picture(512, 256, format)), Ok(format));
        }
    }

    #[test]
    fn refuses_everything_else() {
        let whole = picture(64, 64, ImageFormat::Png);
        let mut damaged = whole.clone();
        let middle = damaged.len() / 2;
        damaged[middle] ^= 0xff;
        for (what, bytes) in [
            ("nothing", vec![]),
            ("a web page", b"<!doctype html><script>alert(1)</script>".to_vec()),
            ("an SVG", b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>".to_vec()),
            ("a GIF", b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec()),
            ("only the start of a PNG", whole[..whole.len() / 2].to_vec()),
            ("a damaged PNG", damaged),
            ("too tall", picture(10, 257, ImageFormat::Png)),
            ("too wide", picture(513, 10, ImageFormat::Png)),
            ("too many bytes", [picture(8, 8, ImageFormat::Png), vec![0; MAX_BYTES]].concat()),
        ] {
            assert!(check(&bytes).is_err(), "accepted {what}");
        }
    }
}
