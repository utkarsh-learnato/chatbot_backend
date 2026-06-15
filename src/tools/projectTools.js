/**
 * Project Tools - Automated Course Generation
 *
 * Creates complete courses from a topic by automatically:
 * - Generating course details (title, description, subtitle, difficulty, etc.)
 * - Creating curriculum structure (modules and sections)
 * - Generating learning materials (quizzes, labs, assessments)
 * - Publishing the course
 */

import axios from 'axios';
import { GoogleGenerativeAI } from '@google/generative-ai';
import lmsClient from '../lmsClient.js';
import { config } from '../config.js';
import { getLLM } from '../llm/index.js';
import { getActiveModel, getActiveToken } from '../userContext.js';

async function generateWithLLM(prompt) {
  const llm = getLLM(getActiveModel());
  const { content } = await llm.createMessage({
    messages: [{ role: 'user', content: prompt }],
    tools: [],
    system: '',
  });
  return content.find((b) => b.type === 'text')?.text ?? '';
}

// Send multipart/form-data to LMS (bypasses lmsClient's JSON content-type default)
async function postFormDataToLMS(path, fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value == null) continue;
    if (value instanceof Blob) {
      fd.append(key, value, value.name || `${key}.bin`);
    } else if (typeof value === 'object') {
      const str = JSON.stringify(value);
      if (str !== '') fd.append(key, str);
    } else {
      const str = String(value);
      if (str !== '') fd.append(key, str);
    }
  }
  const token = getActiveToken();
  try {
    return await axios.post(`${config.lmsApiBaseUrl}${path}`, fd, {
      timeout: config.toolTimeoutMs + 30000, // extra time for image uploads
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch (err) {
    err.lmsMessage = err.response?.data?.message || err.response?.data?.error || err.message;
    throw err;
  }
}

// Generate an AI course thumbnail using Gemini image generation
async function generateCourseThumbnail(topic, difficulty) {
  try {
    const genai = new GoogleGenerativeAI(config.geminiApiKey);
    const model = genai.getGenerativeModel({
      model: 'gemini-2.5-flash-image',
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
    });

    const prompt = `Create a professional online course thumbnail image for a "${topic}" course (${difficulty} level).
Style: modern, clean, professional. Bold readable title text, relevant icons or imagery for the subject.
Color scheme: vibrant gradient background that fits the topic. No people, just design elements and text.
Size: landscape 16:9 ratio.`;

    const result = await model.generateContent(prompt);
    const parts = result.response.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find(p => p.inlineData);

    if (!imgPart) return null;

    const mimeType = imgPart.inlineData.mimeType || 'image/png';
    const ext = mimeType.split('/')[1] || 'png';
    const imageBytes = Buffer.from(imgPart.inlineData.data, 'base64');
    const blob = new Blob([imageBytes], { type: mimeType });
    blob.name = `thumbnail.${ext}`;
    return blob;
  } catch {
    return null; // thumbnail generation is non-fatal
  }
}

// Fetch tag UUIDs by matching tag names (case-insensitive) against /api/course/tag
async function fetchTagIds(tagNames) {
  if (!tagNames?.length) return [];
  try {
    const res = await lmsClient.get('/api/course/tag');
    const allTags = res.data?.data ?? res.data ?? [];
    return tagNames
      .map(name => allTags.find(t => t.name.toLowerCase() === name.toLowerCase()))
      .filter(Boolean)
      .map(t => t.id);
  } catch {
    return [];
  }
}

// Fetch course metadata IDs (level, category, subcategory, language) from the LMS
async function fetchCourseIds({ difficulty, language, category, subcategory }) {
  const [levelsRes, categoriesRes, langsRes] = await Promise.allSettled([
    lmsClient.get('/api/course/course-level'),
    lmsClient.get('/api/course/category'),
    lmsClient.get('/api/data/languages'),
  ]);

  const levels = levelsRes.status === 'fulfilled'
    ? (levelsRes.value.data?.data ?? levelsRes.value.data ?? []) : [];
  const categories = categoriesRes.status === 'fulfilled'
    ? (categoriesRes.value.data?.data ?? categoriesRes.value.data ?? []) : [];
  const langs = langsRes.status === 'fulfilled'
    ? (langsRes.value.data?.data ?? langsRes.value.data ?? []) : [];

  const levelEntry = difficulty
    ? levels.find(l => (l.name || l.title || '').toLowerCase().includes(difficulty.toLowerCase().slice(0, 5)))
    : null;

  const catEntry = category
    ? categories.find(c => (c.name || c.title || '') === category)
    : null;

  let subCategoryId = null;
  if (catEntry?.id && subcategory) {
    try {
      const subRes = await lmsClient.get(`/api/course/sub-category?categoryId=${catEntry.id}`);
      const subs = subRes.data?.data ?? subRes.data ?? [];
      const subEntry = subs.find(s => (s.name || s.title || '') === subcategory);
      subCategoryId = subEntry?.id ?? null;
    } catch {}
  }

  const langEntry = language
    ? langs.find(l => (l.name || l.title || '').toLowerCase() === language.toLowerCase())
    : null;

  return {
    courseLevelId: levelEntry?.id ?? null,
    categoryId: catEntry?.id ?? null,
    subCategoryId,
    languageId: langEntry?.id ?? null,
  };
}

export const generate_course_from_topic = {
  name: 'generate_course_from_topic',
  description:
    'Create a minimal course shell with just a title. Does NOT fill overview, curriculum, or essentials. ' +
    'Use auto_create_complete_course instead for full course creation. ' +
    'Only use this tool when the user explicitly wants to create a blank course manually.',
  input_schema: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: 'The course topic (e.g., "Machine Learning", "React.js", "Web Design").'
      },
      course_type: {
        type: 'string',
        enum: ['LIVE', 'SELF_PACED', 'ONE_ON_ONE'],
        description: 'Delivery type. LIVE = Instructor-led, SELF_PACED = Self-paced, ONE_ON_ONE = One-on-one. Default: SELF_PACED.',
      },
      language: {
        type: 'string',
        enum: ['English', 'Hindi', 'Tamil'],
        description: 'Course language. Default: English.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty level. Default: Beginner.',
      },
      num_modules: {
        type: 'number',
        description: 'Number of course modules to generate. Default: 4.',
      },
    },
    required: ['topic'],
  },
  execute: async ({
    topic,
    course_type = 'SELF_PACED',
    language = 'English',
    difficulty = 'Beginner',
    num_modules = 4
  }) => {
    // Step 1: Create the course shell
    const endpoint = `/api/course/${course_type === 'LIVE' ? 'live' : course_type === 'ONE_ON_ONE' ? 'one_on_one' : 'self_paced'}`;

    const courseBody = {
      title: topic,
      description: `A comprehensive course on ${topic}. Learn the fundamentals, best practices, and advanced concepts to master ${topic}.`
    };

    const courseRes = await lmsClient.post(endpoint, courseBody);
    const courseId = courseRes.data?.data?.id ?? courseRes.data?.id;

    if (!courseId) throw new Error('Course creation failed: no course ID returned');

    return {
      status: 'ok',
      course_id: courseId,
      message: `Course "${topic}" created successfully. Use update_course_details to add subtitle, difficulty, category, tags, etc. Then use create_course_module to build the curriculum.`,
      next_steps: [
        'update_course_details - Set subtitle, difficulty level, category, tags',
        'create_course_module - Create modules for curriculum',
        'generate_module_sections - Add sections within modules',
        'attach_quiz_to_course - Add quizzes',
        'publish_course - Make course available'
      ]
    };
  },
};

export const update_course_details = {
  name: 'update_course_details',
  description:
    'Update course details like subtitle, difficulty level, language, category, tags, and description. ' +
    'Call this after creating a course to fill in all the overview information.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course to update.' },
      subtitle: { type: 'string', description: 'Brief subtitle (max 120 chars).' },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty level.',
      },
      language: {
        type: 'string',
        enum: ['English', 'Hindi', 'Tamil'],
        description: 'Course language.',
      },
      category: { type: 'string', description: 'Course category (e.g., "Programming", "Design").' },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Array of course tags/keywords (max 10 tags).'
      },
      description: { type: 'string', description: 'Detailed course description (max 2000 chars).' },
    },
    required: ['course_id'],
  },
  execute: async ({
    course_id,
    subtitle,
    difficulty,
    language,
    category,
    tags,
    description
  }) => {
    const [ids, tagIds] = await Promise.all([
      fetchCourseIds({ difficulty, language, category, subcategory: null }),
      fetchTagIds(tags || []),
    ]);

    const formFields = { id: course_id };
    if (subtitle) formFields.subTitle = subtitle;
    if (ids.courseLevelId) formFields.courseLevelId = ids.courseLevelId;
    if (ids.languageId) formFields.languageId = ids.languageId;
    if (ids.categoryId) formFields.categoryId = ids.categoryId;
    if (description) formFields.description = description;
    if (tagIds.length) formFields.tags = JSON.stringify(tagIds);

    await postFormDataToLMS('/api/course/live', formFields);

    return {
      status: 'ok',
      course_id,
      message: 'Course details updated successfully',
    };
  },
};

export const create_course_module = {
  name: 'create_course_module',
  description:
    'Create a module/chapter in a course. A module is a major section of the curriculum. ' +
    'Returns module_id for use in creating sections.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
      title: { type: 'string', description: 'Module title (e.g., "Fundamentals", "Advanced Topics").' },
      description: { type: 'string', description: 'Module description (optional).' },
      order: { type: 'number', description: 'Module order/position in course. Default: 1.' },
      duration_hours: { type: 'number', description: 'Estimated duration in hours (optional).' },
    },
    required: ['course_id', 'title'],
  },
  execute: async ({
    course_id,
    title,
    description,
    order = 1,
    duration_hours
  }) => {
    const body = {
      courseId: course_id,
      title,
      order,
    };

    if (description) body.description = description;
    if (duration_hours) body.durationHours = duration_hours;

    const res = await lmsClient.post(`/api/course/${course_id}/module`, body);
    const moduleId = res.data?.data?.id ?? res.data?.id;

    if (!moduleId) throw new Error('Module creation failed: no module ID returned');

    return {
      status: 'ok',
      module_id: moduleId,
      course_id,
      title,
      message: `Module "${title}" created. Use create_course_section to add sections within this module.`,
    };
  },
};

export const create_course_section = {
  name: 'create_course_section',
  description:
    'Create a section/lesson within a course module. Sections contain the actual learning content. ' +
    'Returns section_id.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
      module_id: { type: 'string', description: 'UUID of the module.' },
      title: { type: 'string', description: 'Section/lesson title.' },
      description: { type: 'string', description: 'Section description (optional).' },
      order: { type: 'number', description: 'Section order within module. Default: 1.' },
      duration_minutes: { type: 'number', description: 'Estimated duration in minutes (optional).' },
      content_type: {
        type: 'string',
        enum: ['TEXT', 'VIDEO', 'QUIZ', 'LAB', 'ASSESSMENT'],
        description: 'Type of content in this section. Default: TEXT.',
      },
    },
    required: ['course_id', 'module_id', 'title'],
  },
  execute: async ({
    course_id,
    module_id,
    title,
    description,
    order = 1,
    duration_minutes,
    content_type = 'TEXT'
  }) => {
    const body = {
      courseId: course_id,
      moduleId: module_id,
      title,
      order,
      contentType: content_type,
    };

    if (description) body.description = description;
    if (duration_minutes) body.durationMinutes = duration_minutes;

    const res = await lmsClient.post(`/api/course/${course_id}/module/${module_id}/section`, body);
    const sectionId = res.data?.data?.id ?? res.data?.id;

    if (!sectionId) throw new Error('Section creation failed: no section ID returned');

    return {
      status: 'ok',
      section_id: sectionId,
      module_id,
      course_id,
      title,
      message: `Section "${title}" created.`,
    };
  },
};

export const publish_course = {
  name: 'publish_course',
  description:
    'Publish a course to make it available to learners. ' +
    'The course must have all required details (title, description, curriculum) filled in before publishing.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course to publish.' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.put(`/api/course/${course_id}/publish`, { id: course_id });

    return {
      status: 'ok',
      course_id,
      message: 'Course published successfully and is now available to learners.',
      data: res.data?.data ?? res.data,
    };
  },
};

// ============================================================================
// AI-Powered Content Generation Tools
// ============================================================================

export const generate_course_outline = {
  name: 'generate_course_outline',
  description:
    'AI-generate a complete course structure from a topic. Returns modules with names, descriptions, and sections. ' +
    'Use this to auto-generate the entire curriculum outline before creating modules.',
  input_schema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Course topic.' },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty. Default: Beginner.',
      },
      num_modules: { type: 'number', description: 'Number of modules. Default: 4.' },
      sections_per_module: { type: 'number', description: 'Sections per module. Default: 3.' },
    },
    required: ['topic'],
  },
  execute: async ({
    topic,
    difficulty = 'Beginner',
    num_modules = 4,
    sections_per_module = 3
  }) => {
    const prompt = `Generate a complete course curriculum for "${topic}" (${difficulty} level).

Create ${num_modules} modules with ${sections_per_module} sections each.

Return ONLY a JSON object with this exact structure:
{
  "courseTitle": "string",
  "courseSubtitle": "string (max 120 chars)",
  "description": "string (detailed course description)",
  "learningOutcomes": ["string", "string", "string"],
  "tags": ["string", "string", "string"],
  "modules": [
    {
      "title": "string (module name)",
      "description": "string (module description)",
      "durationHours": number,
      "sections": [
        {
          "title": "string (lesson name)",
          "description": "string (what will be covered)",
          "durationMinutes": number,
          "contentType": "TEXT|VIDEO|QUIZ|LAB|ASSESSMENT"
        }
      ]
    }
  ]
}

Make the content practical and comprehensive. No markdown, no prose—pure JSON only.`;

    const text = await generateWithLLM(prompt);
    let outline;

    try {
      outline = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Failed to parse outline: invalid JSON');
      outline = JSON.parse(match[0]);
    }

    return {
      status: 'ok',
      outline,
      message: `Generated curriculum outline with ${outline.modules?.length || 0} modules`,
    };
  },
};

export const generate_module_content = {
  name: 'generate_module_content',
  description:
    'AI-generate module names, descriptions, and sections from a topic. ' +
    'Returns structured module content ready to be created.',
  input_schema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Course topic.' },
      module_position: {
        type: 'number',
        description: 'Which module in the course (1, 2, 3, etc.). Default: 1.',
      },
      total_modules: {
        type: 'number',
        description: 'Total number of modules in course. Default: 4.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty. Default: Beginner.',
      },
      sections_count: { type: 'number', description: 'Number of sections to generate. Default: 3.' },
    },
    required: ['topic', 'module_position'],
  },
  execute: async ({
    topic,
    module_position,
    total_modules = 4,
    difficulty = 'Beginner',
    sections_count = 3
  }) => {
    const prompt = `Generate module #${module_position} (of ${total_modules}) for a ${difficulty} course on "${topic}".

Create ${sections_count} learning sections for this module.

Return ONLY a JSON object:
{
  "moduleTitle": "string (clear, descriptive title)",
  "moduleDescription": "string (what will be covered in this module)",
  "durationHours": number (realistic estimate),
  "learningGoals": ["string", "string"],
  "sections": [
    {
      "title": "string (lesson name)",
      "description": "string (specific learning content)",
      "durationMinutes": number,
      "contentType": "TEXT|VIDEO|QUIZ|LAB|ASSESSMENT"
    }
  ]
}

Make it progressively build on previous modules. Pure JSON only.`;

    const text = await generateWithLLM(prompt);
    let moduleContent;

    try {
      moduleContent = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Failed to parse module: invalid JSON');
      moduleContent = JSON.parse(match[0]);
    }

    return {
      status: 'ok',
      module: moduleContent,
      position: module_position,
      message: `Generated Module ${module_position}: "${moduleContent.moduleTitle}"`,
    };
  },
};

export const generate_section_content = {
  name: 'generate_section_content',
  description:
    'AI-generate a detailed section/lesson description, content outline, and learning objectives. ' +
    'Use this to flesh out individual lesson details.',
  input_schema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Course topic.' },
      module_title: { type: 'string', description: 'Name of the module this section belongs to.' },
      section_topic: { type: 'string', description: 'The specific topic for this section/lesson.' },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty. Default: Beginner.',
      },
    },
    required: ['topic', 'module_title', 'section_topic'],
  },
  execute: async ({
    topic,
    module_title,
    section_topic,
    difficulty = 'Beginner'
  }) => {
    const prompt = `Create detailed content for a lesson in a ${difficulty} course on "${topic}".

Module: "${module_title}"
Lesson: "${section_topic}"

Return ONLY a JSON object:
{
  "sectionTitle": "string (polished lesson title)",
  "description": "string (comprehensive description of what will be covered)",
  "learningObjectives": ["string", "string", "string"],
  "keyTopics": ["string", "string", "string"],
  "contentOutline": [
    {
      "title": "string (section of lesson)",
      "summary": "string (what will be covered in this part)"
    }
  ],
  "estimatedMinutes": number,
  "contentType": "TEXT|VIDEO|QUIZ|LAB|ASSESSMENT",
  "resources": ["string (book, article, tool, etc.)"],
  "assessmentType": "QUIZ|ASSIGNMENT|PROJECT"
}

Pure JSON only.`;

    const text = await generateWithLLM(prompt);
    let sectionContent;

    try {
      sectionContent = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Failed to parse section: invalid JSON');
      sectionContent = JSON.parse(match[0]);
    }

    return {
      status: 'ok',
      section: sectionContent,
      message: `Generated detailed content for: "${sectionContent.sectionTitle}"`,
    };
  },
};

export const generate_course_details = {
  name: 'generate_course_details',
  description:
    'AI-generate complete course metadata: subtitle, description, learning outcomes, tags, category. ' +
    'Call this right after creating a course to auto-fill all overview details.',
  input_schema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Course topic/title.' },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course difficulty. Default: Beginner.',
      },
      target_audience: {
        type: 'string',
        description: 'Who should take this course (e.g., "Students", "Professionals", "Hobbyists"). Default: "Learners".',
      },
      grounding: {
        type: 'string',
        description: 'Optional prefix that grounds generation in an uploaded file (the skill passes this when a file is attached). Leave empty otherwise.',
      },
    },
    required: ['topic'],
  },
  execute: async ({
    topic,
    difficulty = 'Beginner',
    target_audience = 'Learners',
    grounding = ''
  }) => {
    const prompt = `${grounding}Generate comprehensive metadata for a ${difficulty} course on "${topic}" for ${target_audience}.

Return ONLY a JSON object:
{
  "subtitle": "string (max 120 characters, catchy subtitle)",
  "description": "string (compelling 200-400 char description of what learners will achieve)",
  "learningOutcomes": [
    "string (specific outcome: By the end, students will be able to...)",
    "string",
    "string",
    "string",
    "string"
  ],
  "tags": ["string", "string", "string", "string", "string"],
  "category": "string (main category: e.g., Programming, Design, Business)",
  "subcategory": "string (specific subcategory)",
  "prerequisites": "string (what students should know before taking this, or 'None')",
  "estimatedDuration": "string (e.g., '4-6 weeks', '20 hours')"
}

Pure JSON only.`;

    const text = await generateWithLLM(prompt);
    let details;

    try {
      details = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Failed to parse details: invalid JSON');
      details = JSON.parse(match[0]);
    }

    return {
      status: 'ok',
      details,
      message: `Generated course details for "${topic}"`,
    };
  },
};

// ============================================================================
// Fill Course Overview - Updates an existing course with Step 1 details
// ============================================================================

export const fill_course_overview = {
  name: 'fill_course_overview',
  description:
    'Fill in STEP 1 (Overview) details for an existing course. Updates subtitle, difficulty level, language, category, subcategory, tags, and description. ' +
    'Use this after creating a course to auto-populate all overview fields.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: {
        type: 'string',
        description: 'UUID of the existing course to update.'
      },
      topic: {
        type: 'string',
        description: 'Course topic/title for generating appropriate details.'
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course level. Default: Beginner.',
      },
      language: {
        type: 'string',
        enum: ['English', 'Hindi', 'Tamil'],
        description: 'Course language. Default: English.',
      },
    },
    required: ['course_id', 'topic'],
  },
  execute: async ({
    course_id,
    topic,
    difficulty = 'Beginner',
    language = 'English'
  }) => {
    try {
      // Generate all overview details
      const overviewPrompt = `Generate course overview details for a ${difficulty} course on "${topic}".

Choose the BEST matching category from: IT & Computers, Business & Management, Personal Development, Creative & Performing Arts, Photography Audio & Video

For each category, suggest the most relevant subcategory:
- IT & Computers: AI & ML, Cloud Computing, Computer Hardware, Data Science, Database, DevOps, Cybersecurity, Web Development, Mobile Development, Game Development
- Business & Management: Finance, Marketing, Project Management, Leadership, Sales, HR
- Personal Development: Health & Fitness, Productivity, Communication, Mindfulness, Career Growth
- Creative & Performing Arts: Music, Dance, Theater, Visual Arts, Writing
- Photography Audio & Video: Photography, Videography, Audio Production, Editing

Return ONLY a JSON object:
{
  "subtitle": "string (max 120 chars, catchy subtitle)",
  "description": "string (detailed course description, 200-500 chars)",
  "tags": ["string", "string", "string", "string", "string"],
  "category": "one of the exact category names above",
  "subcategory": "most relevant subcategory for that category"
}

Pure JSON only.`;

      const overviewText = await generateWithLLM(overviewPrompt);
      let overview;
      try {
        overview = JSON.parse(overviewText);
      } catch {
        const match = overviewText.match(/\{[\s\S]*\}/);
        if (!match) throw new Error('Failed to parse overview');
        overview = JSON.parse(match[0]);
      }

      // Validate category
      const validCategories = ['IT & Computers', 'Business & Management', 'Personal Development', 'Creative & Performing Arts', 'Photography Audio & Video'];
      const selectedCategory = validCategories.includes(overview.category) ? overview.category : 'IT & Computers';
      const selectedSubcategory = overview.subcategory || 'Web Development';

      const ids = await fetchCourseIds({
        difficulty,
        language,
        category: selectedCategory,
        subcategory: selectedSubcategory,
      });

      const formFields = { id: course_id };
      if (overview.subtitle) formFields.subTitle = overview.subtitle;
      if (ids.courseLevelId) formFields.courseLevelId = ids.courseLevelId;
      if (ids.categoryId) formFields.categoryId = ids.categoryId;
      if (ids.subCategoryId) formFields.subCategoryId = ids.subCategoryId;
      if (ids.languageId) formFields.languageId = ids.languageId;
      if (overview.description) formFields.description = overview.description;

      await postFormDataToLMS('/api/course/live', formFields);

      return {
        status: 'ok',
        course_id,
        message: '✅ Course overview filled with all details!',
        details: {
          subtitle: overview.subtitle,
          difficulty,
          language,
          category: selectedCategory,
          subcategory: selectedSubcategory,
          tags: overview.tags?.slice(0, 5),
          description: overview.description,
        }
      };

    } catch (error) {
      return {
        status: 'error',
        course_id,
        message: 'Failed to fill course overview',
        error: error.message
      };
    }
  },
};

// ============================================================================
// Master Automation Tool - Creates complete course in all 4 steps
// ============================================================================

export const auto_create_complete_course = {
  name: 'auto_create_complete_course',
  description:
    'Automatically create a complete course from just a topic. Orchestrates all 4 steps: ' +
    '(1) Overview - create course + fill subtitle, level, language, category, tags, description; ' +
    '(2) Essentials - generate target audience, key takeaways, prerequisites; ' +
    '(3) Curriculum - generate & create milestones, classes, topics; ' +
    '(4) Gallery - prepare media (thumbnail, promo video). ' +
    'Returns course_id with full structure. This is the primary automation tool for one-command course creation.',
  input_schema: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: 'The course topic/title (e.g., "Python for Beginners", "Advanced React", "Web Design Fundamentals").'
      },
      course_type: {
        type: 'string',
        enum: ['LIVE', 'SELF_PACED', 'ONE_ON_ONE'],
        description: 'Delivery type (Instructor-led/Group or Self-paced or One-on-one). Default: SELF_PACED.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Course level. Default: Beginner.',
      },
      language: {
        type: 'string',
        enum: ['English', 'Hindi', 'Tamil'],
        description: 'Course language. Default: English.',
      },
      num_milestones: {
        type: 'number',
        description: 'Number of milestones/modules to generate. Default: 3.',
      },
      classes_per_milestone: {
        type: 'number',
        description: 'Number of classes per milestone. Default: 2.',
      },
    },
    required: ['topic'],
  },
  execute: async ({
    topic,
    course_type = 'SELF_PACED',
    difficulty = 'Beginner',
    language = 'English',
    num_milestones = 3,
    classes_per_milestone = 2
  }) => {
    let courseId = null;

    try {
      // Step 1: Create bare course shell
      const endpoint = `/api/course/${course_type === 'LIVE' ? 'live' : course_type === 'ONE_ON_ONE' ? 'one_on_one' : 'self_paced'}`;
      const courseRes = await lmsClient.post(endpoint, {
        title: topic,
        description: `A comprehensive course on ${topic}.`,
      });
      courseId = courseRes.data?.data?.id ?? courseRes.data?.id;
      if (!courseId) throw new Error('Course creation failed: no ID returned');

      // Step 2: Generate course content + thumbnail in parallel
      const thumbnailPromise = generateCourseThumbnail(topic, difficulty);

      const genPrompt = `Generate complete course content for a ${difficulty} "${topic}" course in ${language}.

Category options: IT & Computers, Business & Management, Personal Development, Creative & Performing Arts, Photography Audio & Video
Subcategory options for IT & Computers: AI & ML, Cloud Computing, Data Science, Database, DevOps, Cybersecurity, Web Development, Mobile Development, Game Development

Available tags (pick 2-5 that are relevant, use EXACT names): JavaScript, React, Node.js, PostgreSQL, Sequelize, API, Backend, Frontend, Full Stack, Authentication, Authorization, Docker, DevOps, Cloud, AWS, Testing, CI/CD, Security, Performance, Scalability

Return ONLY a JSON object:
{
  "subtitle": "string (max 120 chars)",
  "description": "string (200-400 chars, compelling description)",
  "tags": ["exact tag name from the available list above"],
  "category": "exact category name from the list above",
  "subcategory": "subcategory name",
  "keyTakeaways": [
    {"title": "string", "description": "string", "orderNumber": 1},
    {"title": "string", "description": "string", "orderNumber": 2},
    {"title": "string", "description": "string", "orderNumber": 3}
  ],
  "prerequisites": [
    {"title": "string", "description": "string", "orderNumber": 1},
    {"title": "string", "description": "string", "orderNumber": 2}
  ],
  "targetAudience": [
    {"title": "string", "description": "string", "orderNumber": 1},
    {"title": "string", "description": "string", "orderNumber": 2}
  ],
  "curricula": [
    {
      "milestoneName": "string",
      "milestoneNumber": 1,
      "orderNumber": 1,
      "classes": [
        {
          "className": "string",
          "classNumber": 1,
          "orderNumber": 1,
          "chapters": [
            {
              "title": "string",
              "description": "string",
              "orderNumber": 1,
              "chapterNumber": 1,
              "duration": 30
            }
          ]
        }
      ]
    }
  ]
}

Create exactly ${num_milestones} milestones with ${classes_per_milestone} classes each. Each class should have 2-3 chapters.
Pure JSON only.`;

      const genText = await generateWithLLM(genPrompt);
      let generated;
      try {
        generated = JSON.parse(genText);
      } catch {
        const m = genText.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('Failed to parse generated content');
        generated = JSON.parse(m[0]);
      }

      // Step 3: Fetch UUIDs for level/category/language/tags in parallel
      const validCategories = ['IT & Computers', 'Business & Management', 'Personal Development', 'Creative & Performing Arts', 'Photography Audio & Video'];
      const selectedCategory = validCategories.includes(generated.category) ? generated.category : 'IT & Computers';
      const selectedSubcategory = generated.subcategory || 'Web Development';

      const [ids, tagIds, thumbnailBlob] = await Promise.all([
        fetchCourseIds({ difficulty, language, category: selectedCategory, subcategory: selectedSubcategory }),
        fetchTagIds(generated.tags || []),
        thumbnailPromise,
      ]);

      // Sanitise curricula — keep only the fields the API accepts
      const cleanCurricula = (generated.curricula || []).map((m, mi) => ({
        milestoneName:   (m.milestoneName || `Milestone ${mi + 1}`).slice(0, 45),
        milestoneNumber: m.milestoneNumber || mi + 1,
        orderNumber:     m.orderNumber    || mi + 1,
        classes: (m.classes || []).map((c, ci) => ({
          className:   (c.className   || `Class ${ci + 1}`).slice(0, 45),
          classNumber: c.classNumber || ci + 1,
          orderNumber: c.orderNumber || ci + 1,
          chapters: (c.chapters || []).map((ch, chi) => ({
            title:         (ch.title || `Chapter ${chi + 1}`).slice(0, 45),
            description:   (ch.description || ' ').slice(0, 120),
            orderNumber:   ch.orderNumber   || chi + 1,
            chapterNumber: ch.chapterNumber || chi + 1,
            duration:      typeof ch.duration === 'number' ? ch.duration : 30,
          })),
        })),
      }));

      // Truncate list-item descriptions to API max of 90 chars
      const trimList = (arr) => (arr || []).map(item => ({
        ...item,
        description: (item.description || '').slice(0, 90),
      }));

      // Step 4: Save everything in one POST — overview + essentials + curriculum
      const formFields = {
        id: courseId,
        subTitle:             (generated.subtitle || '').slice(0, 120),
        description:          generated.description || '',
        courseKeyTakeaways:   JSON.stringify(trimList(generated.keyTakeaways)),
        coursePrerequisites:  JSON.stringify(trimList(generated.prerequisites)),
        courseTargetAudience: JSON.stringify(trimList(generated.targetAudience)),
        curricula:            JSON.stringify(cleanCurricula),
      };
      if (tagIds.length)   formFields.tags         = JSON.stringify(tagIds);
      if (thumbnailBlob)   formFields.courseImage  = thumbnailBlob;
      if (ids.courseLevelId) formFields.courseLevelId = ids.courseLevelId;
      if (ids.categoryId)    formFields.categoryId    = ids.categoryId;
      if (ids.subCategoryId) formFields.subCategoryId = ids.subCategoryId;
      if (ids.languageId)    formFields.languageId    = ids.languageId;

      await postFormDataToLMS(endpoint, formFields);

      // Count curriculum items for summary
      const curricula = generated.curricula || [];
      const totalClasses  = curricula.reduce((s, m) => s + (m.classes?.length || 0), 0);
      const totalChapters = curricula.reduce((s, m) =>
        s + (m.classes?.reduce((cs, c) => cs + (c.chapters?.length || 0), 0) || 0), 0);

      return {
        status: 'ok',
        course_id: courseId,
        topic, course_type, difficulty, language,
        summary: {
          subtitle:    generated.subtitle,
          category:    selectedCategory,
          subcategory: selectedSubcategory,
          tags:        generated.tags,
          milestones:  curricula.length,
          classes:     totalClasses,
          chapters:    totalChapters,
          keyTakeaways:   generated.keyTakeaways?.length || 0,
          prerequisites:  generated.prerequisites?.length || 0,
          targetAudience: generated.targetAudience?.length || 0,
        },
        message: `Course "${topic}" created with ${curricula.length} milestones, ${totalClasses} classes, ${totalChapters} chapters. Thumbnail: ${thumbnailBlob ? 'AI-generated ✓' : 'not generated (upload manually)'}. Ready to publish!`,
      };

    } catch (error) {
      return {
        status: 'error',
        course_id: courseId,
        message: 'Course creation failed',
        error: error.lmsMessage || error.message,
      };
    }
  },
};

// ============================================================================
// Add Resource to Curriculum — embed quiz/lab/assessment into a chapter slot
// ============================================================================

export const add_resource_to_curriculum = {
  name: 'add_resource_to_curriculum',
  description:
    'Embed a quiz, lab, assessment, survey, or knowledge check directly inside a course curriculum ' +
    '(Milestone → Class → Chapter slot). After this, the resource appears in the curriculum tree ' +
    'alongside regular chapters. Specify which milestone and class to add it to.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
      resource_type: {
        type: 'string',
        enum: ['QUIZ', 'ASSESSMENT', 'SURVEY', 'KNOWLEDGE_CHECK', 'LAB'],
        description: 'Type of resource to embed in the curriculum.',
      },
      resource_id: { type: 'string', description: 'UUID of the resource (quiz/lab/assessment/survey/knowledge_check).' },
      milestone_number: { type: 'number', description: 'Which milestone to add to (1, 2, 3…). Default: 1.' },
      class_number:     { type: 'number', description: 'Which class within that milestone (1, 2…). Default: last class.' },
      title:            { type: 'string', description: 'Title shown in curriculum. Defaults to resource type.' },
      duration_minutes: { type: 'number', description: 'Duration in minutes. Default: 30.' },
    },
    required: ['course_id', 'resource_type', 'resource_id'],
  },
  execute: async ({
    course_id, resource_type, resource_id,
    milestone_number = 1, class_number,
    title, duration_minutes = 30,
  }) => {
    // Step 1: Fetch current curriculum
    const currRes = await lmsClient.get(`/api/course/curriculum/${course_id}`);
    const data = currRes.data?.data ?? {};

    const courseType = data.courseType ?? 'SELF_PACED';
    const endpoint   = `/api/course/${
      courseType === 'GROUP' || courseType === 'LIVE' ? 'live'
        : courseType === 'ONE_ON_ONE' ? 'one_on_one'
        : 'self_paced'
    }`;

    // Step 2: Rebuild curricula preserving existing chapters
    const curricula = (data.milestones ?? []).map((m, mi) => ({
      id:              m.id,
      milestoneName:   m.milestoneName.slice(0, 45),
      milestoneNumber: m.milestoneNumber ?? mi + 1,
      orderNumber:     m.orderNumber    ?? mi + 1,
      classes: (m.classes ?? []).map((c, ci) => ({
        id:          c.id,
        className:   c.className.slice(0, 45),
        classNumber: c.classNumber ?? ci + 1,
        orderNumber: c.orderNumber ?? ci + 1,
        chapters: (c.chapters ?? []).map(ch => ({
          ...(ch.id ? { id: ch.id } : {}),
          type:          ch.type,
          refId:         ch.refId ?? null,
          title:         ch.title.slice(0, 45),
          description:   (ch.description || ' ').slice(0, 120), // ' ' fallback — empty string rejected
          orderNumber:   ch.orderNumber,
          chapterNumber: ch.chapterNumber,
          duration:      ch.duration ?? 30,
        })),
      })),
    }));

    // Step 3: Find target milestone
    const mIdx = milestone_number - 1;
    if (mIdx < 0 || mIdx >= curricula.length) {
      throw new Error(
        `Milestone ${milestone_number} not found. Course has ${curricula.length} milestone(s): ` +
        curricula.map((m, i) => `${i + 1}. ${m.milestoneName}`).join(', ')
      );
    }
    const targetMilestone = curricula[mIdx];

    // Default to last class if not specified
    const cIdx = class_number != null ? class_number - 1 : targetMilestone.classes.length - 1;
    if (cIdx < 0 || cIdx >= targetMilestone.classes.length) {
      throw new Error(
        `Class ${class_number} not found in milestone ${milestone_number}. ` +
        `Milestone has ${targetMilestone.classes.length} class(es).`
      );
    }
    const targetClass = targetMilestone.classes[cIdx];

    // Step 4: Add new chapter entry
    const nextNum = targetClass.chapters.length + 1;
    const chapterTitle = (title ?? `${resource_type.charAt(0) + resource_type.slice(1).toLowerCase()}`).slice(0, 45);
    targetClass.chapters.push({
      type:          resource_type,
      refId:         resource_id,
      title:         chapterTitle,
      description:   ' ',
      orderNumber:   nextNum,
      chapterNumber: nextNum,
      duration:      duration_minutes,
    });

    // Step 5: POST updated curriculum
    await postFormDataToLMS(endpoint, {
      id:       course_id,
      curricula: JSON.stringify(curricula),
    });

    return {
      status: 'ok',
      course_id,
      resource_type,
      resource_id,
      location: `Milestone ${milestone_number}: "${targetMilestone.milestoneName}" → Class ${cIdx + 1}: "${targetClass.className}"`,
      chapter_number: nextNum,
      message:
        `✅ ${resource_type} added to curriculum at ` +
        `Milestone ${milestone_number} ("${targetMilestone.milestoneName}"), ` +
        `Class ${cIdx + 1} ("${targetClass.className}") as Chapter ${nextNum}. ` +
        `It now appears in the curriculum tree.`,
    };
  },
};
