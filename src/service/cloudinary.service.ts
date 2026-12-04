import { BadRequestException, Injectable } from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';

@Injectable()
export class CloudinaryService {
  async uploadProfilePhoto(file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a profile photo.');
    if (!file.mimetype.startsWith('image/')) throw new BadRequestException('Profile photo must be an image.');
    this.configure();

    const uploaded = await new Promise<{ secure_url: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'hrms/profiles', resource_type: 'image' },
        (error, result) => {
          if (error || !result?.secure_url) reject(error || new Error('Photo upload failed.'));
          else resolve(result);
        },
      );
      stream.end(file.buffer);
    }).catch(() => {
      throw new BadRequestException('Profile photo could not be uploaded.');
    });

    return uploaded.secure_url;
  }

  async uploadPdf(buffer: Buffer, fileName: string) {
    if (!buffer.length) throw new BadRequestException('Offer letter could not be created.');
    this.configure();
    const uploaded = await new Promise<{ secure_url: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'hrms/offers', resource_type: 'raw', use_filename: true, unique_filename: true, filename_override: fileName },
        (error, result) => {
          if (error || !result?.secure_url) reject(error || new Error('Offer upload failed.'));
          else resolve(result);
        },
      );
      stream.end(buffer);
    }).catch(() => {
      throw new BadRequestException('Offer letter could not be stored.');
    });
    return uploaded.secure_url;
  }

  async uploadDataImage(dataUrl: string, folder: string) {
    const match = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
    if (!match) throw new BadRequestException('Punch photo must be an image.');
    const buffer = Buffer.from(match[1].replace(/\s/g, ''), 'base64');
    if (!buffer.length || buffer.length > 2_000_000) throw new BadRequestException('Punch photo is too large.');
    this.configure();
    const uploaded = await new Promise<{ secure_url: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder, resource_type: 'image' },
        (error, result) => {
          if (error || !result?.secure_url) reject(error || new Error('Photo upload failed.'));
          else resolve(result);
        },
      );
      stream.end(buffer);
    }).catch(() => {
      throw new BadRequestException('Punch photo could not be uploaded.');
    });
    return uploaded.secure_url;
  }

  async uploadDocument(file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a document file.');
    this.configure();
    const uploaded = await new Promise<{ secure_url: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'hrms/documents', resource_type: 'auto' },
        (error, result) => {
          if (error || !result?.secure_url) reject(error || new Error('Document upload failed.'));
          else resolve(result);
        },
      );
      stream.end(file.buffer);
    }).catch(() => {
      throw new BadRequestException('Document could not be uploaded.');
    });
    return uploaded.secure_url;
  }

  async uploadChatMedia(dataUrl: string, kind: 'image' | 'audio') {
    const raw = String(dataUrl || '').trim();
    const pattern =
      kind === 'image'
        ? /^data:image\/(?:jpeg|jpg|png|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i
        : /^data:(?:audio|video)\/[a-z0-9.+-]+(?:;[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i;
    const match = pattern.exec(raw);
    if (!match) {
      throw new BadRequestException(kind === 'image' ? 'Invalid chat image format.' : 'Invalid voice note format.');
    }
    const buffer = Buffer.from(match[1].replace(/\s/g, ''), 'base64');
    if (!buffer.length || buffer.length > 8_500_000) {
      throw new BadRequestException('Chat media exceeds the 8 MB limit.');
    }
    this.configure();
    const uploaded = await new Promise<{ secure_url: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'hrms/chat-media', resource_type: kind === 'image' ? 'image' : 'auto' },
        (error, result) => {
          if (error || !result?.secure_url) reject(error || new Error('Chat media upload failed.'));
          else resolve(result);
        },
      );
      stream.end(buffer);
    }).catch(() => {
      throw new BadRequestException('Chat media could not be uploaded.');
    });
    return uploaded.secure_url;
  }

  private configure() {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      throw new BadRequestException('File storage is not configured.');
    }
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret });
  }
}
