// Email không phân biệt hoa thường (Nam@gmail.com và nam@gmail.com là một hộp thư):
// lưu dạng chữ thường, bỏ khoảng trắng; tìm theo lower(email) để khớp cả email cũ còn chữ hoa.
const { User, sequelize } = require('../models');

const normEmail = (v) => String(v || '').trim().toLowerCase().slice(0, 254);

const findUserByEmail = (email, options = {}) =>
  User.findOne({ ...options, where: sequelize.where(sequelize.fn('lower', sequelize.col('email')), normEmail(email)) });

module.exports = { normEmail, findUserByEmail };
