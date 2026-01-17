#!/usr/bin/env node

const sharp = require('sharp');
const fs = require('fs-extra');
const path = require('path');
const glob = require('glob');
const { program } = require('commander');
const chalk = require('chalk');
const ora = require('ora');
const chokidar = require('chokidar');
const { createObjectCsvWriter } = require('csv-writer');

const SEO_CONFIG = require('./seo-keywords.json');

const BASE_DIR = '/Users/kevinlee/Desktop/hr_new_images';
const OUTPUT_DIR = path.join(BASE_DIR, 'optimized');
const BACKUP_DIR = path.join(BASE_DIR, 'backup');
const REPORTS_DIR = path.join(__dirname, 'reports');

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'tiff', 'webp', 'svg'];
const TARGET_QUALITY = 85;
const MAX_WIDTH = 2048;
const MAX_HEIGHT = 2048;

class ImageOptimizer {
  constructor(options = {}) {
    this.options = options;
    this.stats = {
      processed: 0,
      skipped: 0,
      errors: 0,
      totalOriginalSize: 0,
      totalOptimizedSize: 0,
      files: []
    };
  }

  async initialize() {
    await fs.ensureDir(OUTPUT_DIR);
    await fs.ensureDir(BACKUP_DIR);
    await fs.ensureDir(REPORTS_DIR);
  }

  generateSEOFilename(category, index) {
    const { businessName, imageNaming } = SEO_CONFIG;
    const { separator, includeBusinessName, lowercase } = imageNaming;
    
    let filename = includeBusinessName ? businessName : '';
    filename += filename ? separator + category : category;
    filename += separator + String(index).padStart(3, '0');
    
    filename = filename
      .replace(/\s+/g, separator)
      .replace(new RegExp(`${separator}+`, 'g'), separator);
    
    if (lowercase) {
      filename = filename.toLowerCase();
    }
    
    return filename.substring(0, imageNaming.maxLength);
  }

  getMetadataForCategory(category) {
    const categoryConfig = SEO_CONFIG.categories[category] || {};
    const defaultConfig = {
      keywords: SEO_CONFIG.defaultKeywords,
      description: `${SEO_CONFIG.businessName} - ${category}`
    };
    
    return {
      title: `${SEO_CONFIG.businessName} - ${category.charAt(0).toUpperCase() + category.slice(1)}`,
      description: categoryConfig.description || defaultConfig.description,
      keywords: [...(categoryConfig.keywords || []), ...defaultConfig.keywords].slice(0, 10),
      copyright: SEO_CONFIG.copyright,
      creator: SEO_CONFIG.businessName,
      subject: category
    };
  }

  isOptimized(filename) {
    const pattern = new RegExp(`^${SEO_CONFIG.businessName.toLowerCase().replace(/\s+/g, '-')}-.+-\\d{3}\\.webp$`);
    return pattern.test(filename);
  }

  async processImage(inputPath, outputPath, metadata) {
    const spinner = ora(`Processing ${path.basename(inputPath)}`).start();
    
    try {
      const stats = await fs.stat(inputPath);
      const originalSize = stats.size;
      
      const image = sharp(inputPath);
      const imageMetadata = await image.metadata();
      
      let resizeOptions = null;
      if (imageMetadata.width > MAX_WIDTH || imageMetadata.height > MAX_HEIGHT) {
        resizeOptions = {
          width: MAX_WIDTH,
          height: MAX_HEIGHT,
          fit: 'inside',
          withoutEnlargement: true
        };
      }
      
      let pipeline = image;
      if (resizeOptions) {
        pipeline = pipeline.resize(resizeOptions);
      }
      
      await pipeline
        .webp({ quality: TARGET_QUALITY })
        .withMetadata({
          exif: {
            IFD0: {
              ImageDescription: metadata.description,
              Copyright: metadata.copyright,
              Artist: metadata.creator,
              XPTitle: metadata.title,
              XPKeywords: metadata.keywords.join(', '),
              XPSubject: metadata.subject
            }
          }
        })
        .toFile(outputPath);
      
      const jpegPath = outputPath.replace('.webp', '.jpg');
      pipeline = sharp(inputPath);
      if (resizeOptions) {
        pipeline = pipeline.resize(resizeOptions);
      }
      
      await pipeline
        .jpeg({ quality: TARGET_QUALITY, progressive: true })
        .withMetadata({
          exif: {
            IFD0: {
              ImageDescription: metadata.description,
              Copyright: metadata.copyright,
              Artist: metadata.creator,
              XPTitle: metadata.title,
              XPKeywords: metadata.keywords.join(', '),
              XPSubject: metadata.subject
            }
          }
        })
        .toFile(jpegPath);
      
      const optimizedStats = await fs.stat(outputPath);
      const optimizedSize = optimizedStats.size;
      const saved = originalSize - optimizedSize;
      const savedPercent = ((saved / originalSize) * 100).toFixed(1);
      
      this.stats.processed++;
      this.stats.totalOriginalSize += originalSize;
      this.stats.totalOptimizedSize += optimizedSize;
      this.stats.files.push({
        original: path.basename(inputPath),
        optimized: path.basename(outputPath),
        category: metadata.subject,
        originalSize: (originalSize / 1024 / 1024).toFixed(2) + ' MB',
        optimizedSize: (optimizedSize / 1024 / 1024).toFixed(2) + ' MB',
        saved: savedPercent + '%',
        altText: `${metadata.title} - ${metadata.description}`,
        keywords: metadata.keywords.join(', ')
      });
      
      spinner.succeed(chalk.green(`✓ ${path.basename(inputPath)} → ${path.basename(outputPath)} (saved ${savedPercent}%)`));
      
    } catch (error) {
      this.stats.errors++;
      spinner.fail(chalk.red(`✗ Failed to process ${path.basename(inputPath)}: ${error.message}`));
    }
  }

  async processCategory(category) {
    console.log(chalk.cyan(`\n📁 Processing category: ${category}`));
    
    const categoryPath = path.join(BASE_DIR, category);
    const outputCategoryPath = path.join(OUTPUT_DIR, category);
    const backupCategoryPath = path.join(BACKUP_DIR, category);
    
    if (!await fs.pathExists(categoryPath)) {
      console.log(chalk.yellow(`Category folder not found: ${categoryPath}`));
      return;
    }
    
    await fs.ensureDir(outputCategoryPath);
    await fs.ensureDir(backupCategoryPath);
    
    const pattern = path.join(categoryPath, `*.{${IMAGE_EXTENSIONS.join(',')}}`);
    const files = glob.sync(pattern, { nocase: true });
    
    if (files.length === 0) {
      console.log(chalk.yellow(`No images found in ${category}`));
      return;
    }
    
    console.log(chalk.blue(`Found ${files.length} images to process`));
    
    const metadata = this.getMetadataForCategory(category);
    const existingOptimized = await fs.readdir(outputCategoryPath).catch(() => []);
    let imageIndex = existingOptimized.filter(f => f.endsWith('.webp')).length + 1;
    
    for (const file of files) {
      const filename = path.basename(file);
      
      if (this.isOptimized(filename)) {
        console.log(chalk.gray(`⏭ Skipping already optimized: ${filename}`));
        this.stats.skipped++;
        continue;
      }
      
      const backupPath = path.join(backupCategoryPath, filename);
      await fs.copy(file, backupPath, { overwrite: false });
      
      const seoFilename = this.generateSEOFilename(category, imageIndex);
      const outputFilename = `${seoFilename}.webp`;
      const outputPath = path.join(outputCategoryPath, outputFilename);
      
      let finalOutputPath = outputPath;
      let counter = 1;
      while (await fs.pathExists(finalOutputPath)) {
        const dupFilename = `${seoFilename}-${counter}.webp`;
        finalOutputPath = path.join(outputCategoryPath, dupFilename);
        counter++;
      }
      
      await this.processImage(file, finalOutputPath, metadata);
      imageIndex++;
    }
  }

  async processAllCategories() {
    const entries = await fs.readdir(BASE_DIR, { withFileTypes: true });
    const categories = entries
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .filter(name => !['optimized', 'backup'].includes(name));
    
    if (categories.length === 0) {
      console.log(chalk.yellow('\nNo category folders found in ' + BASE_DIR));
      console.log(chalk.blue('Create folders like: treatments/, products/, team/, etc.'));
      return;
    }
    
    console.log(chalk.green(`\nFound ${categories.length} categories: ${categories.join(', ')}`));
    
    for (const category of categories) {
      await this.processCategory(category);
    }
  }

  async generateReport() {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const reportPath = path.join(REPORTS_DIR, `optimization-report-${timestamp}.json`);
    const csvPath = path.join(REPORTS_DIR, `wix-import-${timestamp}.csv`);
    
    const report = {
      timestamp: new Date().toISOString(),
      businessName: SEO_CONFIG.businessName,
      summary: {
        totalProcessed: this.stats.processed,
        totalSkipped: this.stats.skipped,
        totalErrors: this.stats.errors,
        originalSize: (this.stats.totalOriginalSize / 1024 / 1024).toFixed(2) + ' MB',
        optimizedSize: (this.stats.totalOptimizedSize / 1024 / 1024).toFixed(2) + ' MB',
        totalSaved: (this.stats.totalOriginalSize - this.stats.totalOptimizedSize) / 1024 / 1024,
        compressionRatio: ((1 - this.stats.totalOptimizedSize / this.stats.totalOriginalSize) * 100).toFixed(1) + '%'
      },
      files: this.stats.files
    };
    
    await fs.writeJson(reportPath, report, { spaces: 2 });
    
    if (this.stats.files.length > 0) {
      const csvWriter = createObjectCsvWriter({
        path: csvPath,
        header: [
          { id: 'optimized', title: 'Filename' },
          { id: 'altText', title: 'Alt Text' },
          { id: 'keywords', title: 'Keywords' },
          { id: 'category', title: 'Category' }
        ]
      });
      
      await csvWriter.writeRecords(this.stats.files);
      
      console.log(chalk.green(`\n📊 Reports generated:`));
      console.log(chalk.blue(`  - JSON: ${reportPath}`));
      console.log(chalk.blue(`  - CSV for Wix: ${csvPath}`));
    }
  }

  printSummary() {
    console.log(chalk.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
    console.log(chalk.green.bold('✨ Optimization Complete!'));
    console.log(chalk.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
    
    console.log(chalk.white('\n📈 Summary:'));
    console.log(chalk.blue(`  • Processed: ${this.stats.processed} images`));
    console.log(chalk.yellow(`  • Skipped: ${this.stats.skipped} images`));
    if (this.stats.errors > 0) {
      console.log(chalk.red(`  • Errors: ${this.stats.errors} images`));
    }
    
    if (this.stats.processed > 0) {
      const savedMB = (this.stats.totalOriginalSize - this.stats.totalOptimizedSize) / 1024 / 1024;
      const savedPercent = ((1 - this.stats.totalOptimizedSize / this.stats.totalOriginalSize) * 100).toFixed(1);
      
      console.log(chalk.white('\n💾 Storage:'));
      console.log(chalk.gray(`  • Original: ${(this.stats.totalOriginalSize / 1024 / 1024).toFixed(2)} MB`));
      console.log(chalk.green(`  • Optimized: ${(this.stats.totalOptimizedSize / 1024 / 1024).toFixed(2)} MB`));
      console.log(chalk.green.bold(`  • Saved: ${savedMB.toFixed(2)} MB (${savedPercent}%)`));
    }
    
    console.log(chalk.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));
  }

  async watch() {
    console.log(chalk.cyan(`\n👁 Watching for new images in ${BASE_DIR}...`));
    console.log(chalk.gray('Press Ctrl+C to stop\n'));
    
    const watcher = chokidar.watch(`${BASE_DIR}/**/*.{${IMAGE_EXTENSIONS.join(',')}}`, {
      ignored: [
        path.join(BASE_DIR, 'optimized', '**'),
        path.join(BASE_DIR, 'backup', '**')
      ],
      persistent: true,
      ignoreInitial: true
    });
    
    watcher.on('add', async (filePath) => {
      const relativePath = path.relative(BASE_DIR, filePath);
      const category = relativePath.split(path.sep)[0];
      
      if (category && !['optimized', 'backup'].includes(category)) {
        console.log(chalk.yellow(`\n🔔 New image detected: ${relativePath}`));
        await this.processCategory(category);
      }
    });
    
    process.on('SIGINT', () => {
      console.log(chalk.yellow('\n\n👋 Stopping watch mode...'));
      watcher.close();
      process.exit(0);
    });
  }

  async run() {
    await this.initialize();
    
    console.log(chalk.magenta.bold('\n🌟 Honey Rae Aesthetics Image Optimizer'));
    console.log(chalk.gray('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));
    
    if (this.options.watch) {
      await this.processAllCategories();
      await this.watch();
    } else if (this.options.category) {
      await this.processCategory(this.options.category);
    } else {
      await this.processAllCategories();
    }
    
    if (this.stats.processed > 0 || this.stats.skipped > 0) {
      this.printSummary();
      
      if (this.options.report) {
        await this.generateReport();
      }
    }
  }
}

program
  .name('optimize-images')
  .description('Optimize and SEO-enhance images for Honey Rae Aesthetics')
  .version('1.0.0')
  .option('-c, --category <category>', 'Process specific category only')
  .option('-w, --watch', 'Watch for new images')
  .option('-r, --report', 'Generate optimization report')
  .parse(process.argv);

const options = program.opts();

const optimizer = new ImageOptimizer(options);

optimizer.run().catch(error => {
  console.error(chalk.red('\n❌ Error:', error.message));
  process.exit(1);
});